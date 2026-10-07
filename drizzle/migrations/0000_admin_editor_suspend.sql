ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'editor';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS suspended boolean NOT NULL DEFAULT false;