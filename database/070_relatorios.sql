-- Relatório / laudo do atendimento (08/12/2026)
-- Texto livre formatado (mesmo editor do prontuário), com título e CID opcional.
-- Um atendimento pode ter vários ("Novo relatório"), cada um impresso sozinho.
CREATE TABLE IF NOT EXISTS relatorios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  prontuario_id INTEGER NOT NULL REFERENCES prontuarios (id),
  paciente_id INTEGER NOT NULL REFERENCES pacientes (id),
  medico_id INTEGER NOT NULL REFERENCES usuarios (id),
  titulo TEXT NOT NULL DEFAULT 'RELATÓRIO MÉDICO',
  texto_html TEXT NOT NULL DEFAULT '',
  cid_codigo TEXT,
  cid_descricao TEXT,
  data_emissao TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  atualizado_em TEXT
);

CREATE INDEX IF NOT EXISTS idx_relatorios_prontuario ON relatorios (prontuario_id);

-- Mesmo paciente/médico do prontuário (não deixa relatório "solto" em outro paciente).
DROP TRIGGER IF EXISTS trg_relatorio_vinculo_ins;
CREATE TRIGGER trg_relatorio_vinculo_ins
BEFORE INSERT ON relatorios
FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM prontuarios p
   WHERE p.id = NEW.prontuario_id AND p.paciente_id = NEW.paciente_id AND p.medico_id = NEW.medico_id
)
BEGIN
  SELECT RAISE(ABORT, 'relatório não confere com o prontuário');
END;

-- Modelos de relatório ("Aplicar modelo" / "Salvar como modelo"), da clínica toda.
CREATE TABLE IF NOT EXISTS relatorio_modelos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  titulo TEXT NOT NULL DEFAULT 'RELATÓRIO MÉDICO',
  texto_html TEXT NOT NULL DEFAULT '',
  criado_por INTEGER REFERENCES usuarios (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_relatorio_modelo_nome ON relatorio_modelos (nome COLLATE NOCASE);
