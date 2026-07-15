-- ONE-TIME, already applied. NOT part of the idempotent schema. Apply manually once, never re-run casually.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.sections WHERE id IN ('prep','hunt','bag','community')) THEN
    TRUNCATE public.replies, public.topics CASCADE;
    DELETE FROM public.categories WHERE section_id IN ('prep','hunt','bag','community');
    DELETE FROM public.sections   WHERE id IN ('prep','hunt','bag','community');
  END IF;
END $$;
