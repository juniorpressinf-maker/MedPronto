-- Declaração de comparecimento (09/12/2026): do paciente ou do acompanhante,
-- com o período "das HH:MM às HH:MM". Várias por atendimento (ex.: uma do paciente e uma da mãe).
CREATE TABLE IF NOT EXISTS declaracoes_comparecimento (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  prontuario_id INTEGER NOT NULL REFERENCES prontuarios (id),
  paciente_id INTEGER NOT NULL REFERENCES pacientes (id),
  medico_id INTEGER NOT NULL REFERENCES usuarios (id),
  para TEXT NOT NULL DEFAULT 'paciente' CHECK (para IN ('paciente', 'acompanhante')),
  acompanhante_nome TEXT,
  acompanhante_documento TEXT,
  data TEXT NOT NULL,
  hora_inicio TEXT NOT NULL,
  hora_fim TEXT NOT NULL,
  criado_por INTEGER REFERENCES usuarios (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  CHECK (para = 'paciente' OR trim(coalesce(acompanhante_nome, '')) <> ''),
  CHECK (hora_fim >= hora_inicio)
);

CREATE INDEX IF NOT EXISTS idx_declaracoes_prontuario ON declaracoes_comparecimento (prontuario_id);

DROP TRIGGER IF EXISTS trg_declaracao_vinculo_ins;
CREATE TRIGGER trg_declaracao_vinculo_ins
BEFORE INSERT ON declaracoes_comparecimento
FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM prontuarios p
   WHERE p.id = NEW.prontuario_id AND p.paciente_id = NEW.paciente_id AND p.medico_id = NEW.medico_id
)
BEGIN
  SELECT RAISE(ABORT, 'declaração não confere com o prontuário');
END;
