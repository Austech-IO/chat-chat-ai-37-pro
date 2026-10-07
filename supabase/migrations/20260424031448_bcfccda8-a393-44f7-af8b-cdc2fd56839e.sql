
CREATE OR REPLACE FUNCTION public.check_and_increment_daily_usage()
RETURNS TABLE (allowed BOOLEAN, request_count INTEGER, daily_limit INTEGER)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid UUID := auth.uid();
  today DATE := (now() AT TIME ZONE 'utc')::date;
  is_admin BOOLEAN;
  is_pro BOOLEAN;
  the_limit INTEGER;
  cnt INTEGER;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  is_admin := public.has_role(uid, 'admin');
  is_pro := public.has_role(uid, 'pro');

  IF is_admin OR is_pro THEN
    the_limit := 999999;
  ELSE
    the_limit := 30;
  END IF;

  INSERT INTO public.daily_usage (user_id, usage_date, request_count)
  VALUES (uid, today, 0)
  ON CONFLICT (user_id, usage_date) DO NOTHING;

  SELECT du.request_count INTO cnt
  FROM public.daily_usage du
  WHERE du.user_id = uid AND du.usage_date = today
  FOR UPDATE;

  IF cnt >= the_limit THEN
    RETURN QUERY SELECT FALSE, cnt, the_limit;
    RETURN;
  END IF;

  UPDATE public.daily_usage du
  SET request_count = du.request_count + 1
  WHERE du.user_id = uid AND du.usage_date = today
  RETURNING du.request_count INTO cnt;

  RETURN QUERY SELECT TRUE, cnt, the_limit;
END;
$$;
