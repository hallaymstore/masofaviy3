-- Real HEMIS /public/university-profile can return multiple specialty IDs sharing a code & degree_type.
ALTER TABLE academic_programs DROP CONSTRAINT IF EXISTS academic_programs_code_degree_type_key;
CREATE INDEX IF NOT EXISTS idx_academic_programs_code_deg ON academic_programs(code, degree_type);
