-- +goose Up
-- +goose StatementBegin
CREATE TABLE broker_mandates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    property_id uuid NOT NULL REFERENCES properties(id) ON DELETE RESTRICT,
    lease_id uuid NOT NULL UNIQUE REFERENCES leases(id) ON DELETE RESTRICT,
    broker_name text NOT NULL CHECK (length(trim(broker_name)) BETWEEN 2 AND 200),
    broker_email text CHECK (broker_email IS NULL OR length(trim(broker_email)) BETWEEN 3 AND 320),
    brokerage_percent numeric(5,2) NOT NULL CHECK (brokerage_percent BETWEEN 0 AND 100),
    administration_percent numeric(5,2) NOT NULL CHECK (administration_percent BETWEEN 0 AND 100),
    contract_signed boolean NOT NULL DEFAULT false,
    notes text CHECK (notes IS NULL OR length(notes) <= 2000),
    created_by uuid NOT NULL REFERENCES users(id),
    updated_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE broker_fee_payments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    mandate_id uuid NOT NULL REFERENCES broker_mandates(id) ON DELETE RESTRICT,
    fee_type text NOT NULL CHECK (fee_type IN ('brokerage', 'administration')),
    period varchar(7) NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    paid_on date NOT NULL,
    reference text CHECK (reference IS NULL OR length(reference) <= 200),
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX broker_fee_payments_mandate_idx ON broker_fee_payments (mandate_id, period, fee_type);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE broker_fee_payments;
DROP TABLE broker_mandates;
-- +goose StatementEnd
