-- Enable pgcrypto for symmetric AES-256 encryption of stored user API keys
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Isolated private schema to hold the symmetric encryption secret
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private.api_key_master_secrets (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  secret_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

REVOKE ALL ON TABLE private.api_key_master_secrets FROM PUBLIC, anon, authenticated;

INSERT INTO private.api_key_master_secrets (id, secret_key)
VALUES (TRUE, encode(gen_random_bytes(32), 'hex'))
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION private.get_api_key_secret()
RETURNS TEXT
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = private, public, extensions
AS $$
DECLARE
  env_secret TEXT;
  stored_secret TEXT;
BEGIN
  env_secret := NULLIF(current_setting('app.settings.api_key_encryption_secret', true), '');
  IF env_secret IS NOT NULL THEN
    RETURN env_secret;
  END IF;

  SELECT secret_key INTO stored_secret
  FROM private.api_key_master_secrets
  WHERE id = TRUE;

  IF stored_secret IS NULL THEN
    RAISE EXCEPTION 'API key encryption secret is not initialized';
  END IF;

  RETURN stored_secret;
END;
$$;

REVOKE ALL ON FUNCTION private.get_api_key_secret() FROM PUBLIC, anon, authenticated;

-- Upgrade public.user_api_keys to store pgp_sym_encrypt ciphertext instead of plaintext
ALTER TABLE public.user_api_keys
  ADD COLUMN IF NOT EXISTS encrypted_api_key BYTEA,
  ADD COLUMN IF NOT EXISTS key_hint TEXT;

ALTER TABLE public.user_api_keys
  ALTER COLUMN api_key DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.mask_api_key_hint(raw_key TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN raw_key IS NULL OR length(trim(raw_key)) = 0 THEN NULL
    WHEN length(trim(raw_key)) >= 8 THEN left(trim(raw_key), 4) || '••••' || right(trim(raw_key), 4)
    ELSE '••••'
  END;
$$;

-- Migrate any existing plaintext rows into encrypted BYTEA and scrub plaintext column
UPDATE public.user_api_keys
SET
  encrypted_api_key = pgp_sym_encrypt(api_key, private.get_api_key_secret(), 'cipher-algo=aes256'),
  key_hint = public.mask_api_key_hint(api_key),
  api_key = NULL
WHERE api_key IS NOT NULL
  AND length(trim(api_key)) > 0;

-- Defense-in-depth trigger: automatically encrypts any direct write to api_key and clears plaintext
CREATE OR REPLACE FUNCTION public.trg_encrypt_user_api_key()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, extensions
AS $$
BEGIN
  IF NEW.api_key IS NOT NULL AND length(trim(NEW.api_key)) > 0 THEN
    NEW.encrypted_api_key := pgp_sym_encrypt(trim(NEW.api_key), private.get_api_key_secret(), 'cipher-algo=aes256');
    NEW.key_hint := public.mask_api_key_hint(NEW.api_key);
    NEW.api_key := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS encrypt_user_api_key_before_write ON public.user_api_keys;
CREATE TRIGGER encrypt_user_api_key_before_write
  BEFORE INSERT OR UPDATE ON public.user_api_keys
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_encrypt_user_api_key();

-- Client-facing RPC: encrypt and store a user's API key via pgcrypto without returning plaintext
CREATE OR REPLACE FUNCTION public.upsert_user_api_key(
  p_provider TEXT,
  p_api_key TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, extensions
AS $$
DECLARE
  uid UUID := auth.uid();
  cleaned_key TEXT := trim(COALESCE(p_api_key, ''));
  masked_hint TEXT;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_provider NOT IN ('dashscope', 'openrouter') THEN
    RAISE EXCEPTION 'Unsupported provider: %', p_provider;
  END IF;

  IF length(cleaned_key) < 8 THEN
    RAISE EXCEPTION 'API key is too short';
  END IF;

  masked_hint := public.mask_api_key_hint(cleaned_key);

  INSERT INTO public.user_api_keys (user_id, provider, api_key, encrypted_api_key, key_hint)
  VALUES (
    uid,
    p_provider,
    NULL,
    pgp_sym_encrypt(cleaned_key, private.get_api_key_secret(), 'cipher-algo=aes256'),
    masked_hint
  )
  ON CONFLICT (user_id, provider)
  DO UPDATE SET
    api_key = NULL,
    encrypted_api_key = EXCLUDED.encrypted_api_key,
    key_hint = EXCLUDED.key_hint,
    updated_at = now();

  RETURN masked_hint;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_user_api_key(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_user_api_key(TEXT, TEXT) TO authenticated;

-- Client-facing RPC: list configured providers and masked hints (never exposes plaintext or ciphertext)
CREATE OR REPLACE FUNCTION public.list_user_api_key_status()
RETURNS TABLE (
  provider TEXT,
  has_key BOOLEAN,
  key_hint TEXT,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid UUID := auth.uid();
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  RETURN QUERY
  SELECT
    k.provider,
    (k.encrypted_api_key IS NOT NULL OR (k.api_key IS NOT NULL AND length(k.api_key) > 0)) AS has_key,
    k.key_hint,
    k.updated_at
  FROM public.user_api_keys k
  WHERE k.user_id = uid;
END;
$$;

REVOKE ALL ON FUNCTION public.list_user_api_key_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_user_api_key_status() TO authenticated;

-- Client-facing RPC: remove a user's stored API key
CREATE OR REPLACE FUNCTION public.delete_user_api_key(p_provider TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid UUID := auth.uid();
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  DELETE FROM public.user_api_keys
  WHERE user_id = uid
    AND provider = p_provider;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_user_api_key(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_user_api_key(TEXT) TO authenticated;

-- Server-only RPC (service_role exclusively): decrypts key inside Edge Functions
CREATE OR REPLACE FUNCTION public.get_decrypted_user_api_key(
  p_user_id UUID,
  p_provider TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public, private, extensions
AS $$
DECLARE
  cipher_val BYTEA;
  legacy_plain TEXT;
BEGIN
  SELECT k.encrypted_api_key, k.api_key
  INTO cipher_val, legacy_plain
  FROM public.user_api_keys k
  WHERE k.user_id = p_user_id
    AND k.provider = p_provider
  LIMIT 1;

  IF cipher_val IS NOT NULL THEN
    RETURN pgp_sym_decrypt(cipher_val, private.get_api_key_secret())::TEXT;
  END IF;

  RETURN NULLIF(legacy_plain, '');
END;
$$;

REVOKE ALL ON FUNCTION public.get_decrypted_user_api_key(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_decrypted_user_api_key(UUID, TEXT) TO service_role;
