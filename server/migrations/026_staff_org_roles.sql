-- Allow organization-specific staff roles/positions from synced org databases
ALTER TABLE public.staff DROP CONSTRAINT IF EXISTS staff_role_check;
