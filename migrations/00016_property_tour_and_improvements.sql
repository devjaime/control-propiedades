-- +goose Up
-- +goose StatementBegin
CREATE TABLE property_tours (
    property_id uuid PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
    organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    layout jsonb NOT NULL CHECK (jsonb_typeof(layout) = 'object'),
    updated_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0)
);

CREATE TABLE property_improvements (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    property_id uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
    title text NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 200),
    notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
    category text NOT NULL CHECK (category IN (
        'paint', 'flooring', 'kitchen', 'bathroom', 'electrical', 'plumbing',
        'openings', 'outdoor', 'furniture', 'security', 'repair', 'other'
    )),
    status text NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'quoted', 'approved', 'done', 'discarded')),
    priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
    estimated_amount_minor bigint NOT NULL DEFAULT 0 CHECK (estimated_amount_minor >= 0),
    actual_amount_minor bigint CHECK (actual_amount_minor IS NULL OR actual_amount_minor >= 0),
    currency_code varchar(3) NOT NULL DEFAULT 'CLP' CHECK (currency_code ~ '^[A-Z]{3}$'),
    floor_index integer NOT NULL CHECK (floor_index BETWEEN 0 AND 9),
    room_id text NOT NULL DEFAULT '' CHECK (length(room_id) <= 60),
    position_x double precision NOT NULL,
    position_y double precision NOT NULL,
    position_z double precision NOT NULL,
    created_by uuid NOT NULL REFERENCES users(id),
    updated_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0)
);
CREATE INDEX property_improvements_property_idx
    ON property_improvements (organization_id, property_id, created_at);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE property_improvements;
DROP TABLE property_tours;
-- +goose StatementEnd
