-- Industries: the list a member picks from, which ET Insights categories belong to each, and which industries affect it.
-- Additions only: nothing existing is changed or removed.
CREATE TABLE "industries" (
  "id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "et_categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "related_ids" UUID[] DEFAULT ARRAY[]::UUID[],
  "sort" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "industries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "industries_name_key" ON "industries"("name");

ALTER TABLE "users" ADD COLUMN "industry_id" UUID;
CREATE INDEX "users_industry_id_idx" ON "users"("industry_id");
ALTER TABLE "users" ADD CONSTRAINT "users_industry_id_fkey" FOREIGN KEY ("industry_id") REFERENCES "industries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

INSERT INTO "industries" ("id", "name", "et_categories", "sort") VALUES
  (gen_random_uuid(), 'Agriculture', ARRAY['Agriculture']::TEXT[], 1),
  (gen_random_uuid(), 'Auto & Transportation', ARRAY['Auto & Transportation']::TEXT[], 2),
  (gen_random_uuid(), 'Aviation', ARRAY['Aviation']::TEXT[], 3),
  (gen_random_uuid(), 'BFSI', ARRAY['BFSI', 'Fintech']::TEXT[], 4),
  (gen_random_uuid(), 'Construction & Infrastructure', ARRAY['Real Estate']::TEXT[], 5),
  (gen_random_uuid(), 'Defence & Aerospace', ARRAY['Defence & Aerospace']::TEXT[], 6),
  (gen_random_uuid(), 'E-commerce', ARRAY['E-commerce']::TEXT[], 7),
  (gen_random_uuid(), 'Education', ARRAY['Education']::TEXT[], 8),
  (gen_random_uuid(), 'Energy', ARRAY['Energy']::TEXT[], 9),
  (gen_random_uuid(), 'FMCG', ARRAY['FMCG']::TEXT[], 10),
  (gen_random_uuid(), 'Healthcare', ARRAY['Healthcare']::TEXT[], 11),
  (gen_random_uuid(), 'HR', ARRAY['HR']::TEXT[], 12),
  (gen_random_uuid(), 'IT & Software', ARRAY['Technology', 'Artificial Intelligence', 'Cloud', 'Cyber Security', 'Big Data', 'IoT', 'Innovation']::TEXT[], 13),
  (gen_random_uuid(), 'Lifestyle', ARRAY['Lifestyle']::TEXT[], 14),
  (gen_random_uuid(), 'Logistics', ARRAY['Logistics']::TEXT[], 15),
  (gen_random_uuid(), 'Manufacturing', ARRAY['Manufacturing']::TEXT[], 16),
  (gen_random_uuid(), 'Marketing', ARRAY['Marketing']::TEXT[], 17),
  (gen_random_uuid(), 'Media & Entertainment', ARRAY['Media & Entertainment']::TEXT[], 18),
  (gen_random_uuid(), 'Oil & Gas', ARRAY['Oil & Gas']::TEXT[], 19),
  (gen_random_uuid(), 'Pharma', ARRAY['Healthcare']::TEXT[], 20),
  (gen_random_uuid(), 'Ports and Shipping', ARRAY['Ports and Shipping']::TEXT[], 21),
  (gen_random_uuid(), 'Real Estate', ARRAY['Real Estate']::TEXT[], 22),
  (gen_random_uuid(), 'Retail', ARRAY['Retail']::TEXT[], 23),
  (gen_random_uuid(), 'Steel & Metals', ARRAY['Manufacturing']::TEXT[], 24),
  (gen_random_uuid(), 'Telecom', ARRAY['Telecom']::TEXT[], 25),
  (gen_random_uuid(), 'Travel & Leisure', ARRAY['Travel & Leisure']::TEXT[], 26),
  (gen_random_uuid(), 'Other', ARRAY[]::TEXT[], 999);

-- Link each industry to the others that affect it (by name, resolved to ids).
UPDATE "industries" AS i SET "related_ids" = ARRAY(SELECT r."id" FROM "industries" r WHERE r."name" = ANY(l.related))
FROM (VALUES
  ('Agriculture', ARRAY['FMCG', 'Retail', 'Logistics', 'Energy']::TEXT[]),
  ('Auto & Transportation', ARRAY['Steel & Metals', 'Manufacturing', 'Energy', 'Oil & Gas', 'Logistics', 'IT & Software']::TEXT[]),
  ('Aviation', ARRAY['Travel & Leisure', 'Defence & Aerospace', 'Oil & Gas', 'Logistics']::TEXT[]),
  ('BFSI', ARRAY['Real Estate', 'Construction & Infrastructure', 'IT & Software', 'Retail', 'E-commerce']::TEXT[]),
  ('Construction & Infrastructure', ARRAY['Steel & Metals', 'Real Estate', 'Energy', 'Logistics', 'BFSI', 'Ports and Shipping']::TEXT[]),
  ('Defence & Aerospace', ARRAY['Aviation', 'Manufacturing', 'Steel & Metals', 'IT & Software']::TEXT[]),
  ('E-commerce', ARRAY['Retail', 'Logistics', 'IT & Software', 'FMCG', 'BFSI']::TEXT[]),
  ('Education', ARRAY['IT & Software', 'Healthcare', 'Media & Entertainment']::TEXT[]),
  ('Energy', ARRAY['Oil & Gas', 'Manufacturing', 'Steel & Metals', 'Construction & Infrastructure', 'Auto & Transportation']::TEXT[]),
  ('FMCG', ARRAY['Agriculture', 'Retail', 'E-commerce', 'Logistics', 'Marketing']::TEXT[]),
  ('Healthcare', ARRAY['Pharma', 'IT & Software', 'Education', 'BFSI']::TEXT[]),
  ('HR', ARRAY['IT & Software', 'Education', 'BFSI']::TEXT[]),
  ('IT & Software', ARRAY['BFSI', 'Telecom', 'E-commerce', 'Education', 'Healthcare', 'Media & Entertainment']::TEXT[]),
  ('Lifestyle', ARRAY['Retail', 'Travel & Leisure', 'Media & Entertainment', 'FMCG']::TEXT[]),
  ('Logistics', ARRAY['E-commerce', 'Retail', 'Manufacturing', 'Auto & Transportation', 'Ports and Shipping', 'Agriculture']::TEXT[]),
  ('Manufacturing', ARRAY['Steel & Metals', 'Auto & Transportation', 'Energy', 'Logistics', 'IT & Software', 'Defence & Aerospace']::TEXT[]),
  ('Marketing', ARRAY['Media & Entertainment', 'FMCG', 'Retail', 'E-commerce']::TEXT[]),
  ('Media & Entertainment', ARRAY['Marketing', 'IT & Software', 'Telecom', 'Lifestyle']::TEXT[]),
  ('Oil & Gas', ARRAY['Energy', 'Auto & Transportation', 'Aviation', 'Ports and Shipping']::TEXT[]),
  ('Pharma', ARRAY['Healthcare', 'Manufacturing', 'IT & Software', 'Agriculture']::TEXT[]),
  ('Ports and Shipping', ARRAY['Logistics', 'Oil & Gas', 'Construction & Infrastructure', 'Steel & Metals']::TEXT[]),
  ('Real Estate', ARRAY['Construction & Infrastructure', 'BFSI', 'Steel & Metals', 'Travel & Leisure']::TEXT[]),
  ('Retail', ARRAY['FMCG', 'E-commerce', 'Logistics', 'Lifestyle', 'Marketing']::TEXT[]),
  ('Steel & Metals', ARRAY['Construction & Infrastructure', 'Auto & Transportation', 'Manufacturing', 'Energy', 'Real Estate', 'Defence & Aerospace', 'Ports and Shipping']::TEXT[]),
  ('Telecom', ARRAY['IT & Software', 'Media & Entertainment', 'BFSI']::TEXT[]),
  ('Travel & Leisure', ARRAY['Aviation', 'Lifestyle', 'Real Estate', 'Media & Entertainment']::TEXT[])
) AS l(name, related)
WHERE i."name" = l.name;
