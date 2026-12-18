-- Support customer self-service deletion while retaining payment audit records.
-- Payment attempts must survive Auth-user deletion for reconciliation/refund history.
ALTER TABLE public.payment_attempts
    ALTER COLUMN customer_id DROP NOT NULL;

ALTER TABLE public.payment_attempts
    DROP CONSTRAINT IF EXISTS payment_attempts_customer_id_fkey;

ALTER TABLE public.payment_attempts
    ADD CONSTRAINT payment_attempts_customer_id_fkey
    FOREIGN KEY (customer_id) REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS payment_attempts_customer_id_idx
    ON public.payment_attempts(customer_id)
    WHERE customer_id IS NOT NULL;
