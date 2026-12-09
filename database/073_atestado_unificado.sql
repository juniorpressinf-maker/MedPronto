-- Atestado / Declaração numa aba só (09/12/2026).
-- tipo: 'dias' (afastamento por dias) | 'horario' (das HH:MM às HH:MM) | 'declaracao' (comparecimento, sem CID)
-- para: 'paciente' | 'acompanhante' (nome do acompanhante no lugar do paciente)
-- emitido_em: quando foi emitido de verdade (pode ser dias depois do atendimento; sai no rodapé).
ALTER TABLE atestados ADD COLUMN tipo TEXT NOT NULL DEFAULT 'dias';
ALTER TABLE atestados ADD COLUMN para TEXT NOT NULL DEFAULT 'paciente';
ALTER TABLE atestados ADD COLUMN acompanhante_nome TEXT;
ALTER TABLE atestados ADD COLUMN acompanhante_documento TEXT;
ALTER TABLE atestados ADD COLUMN data_referencia TEXT;
ALTER TABLE atestados ADD COLUMN hora_inicio TEXT;
ALTER TABLE atestados ADD COLUMN hora_fim TEXT;
ALTER TABLE atestados ADD COLUMN emitido_em TEXT;
ALTER TABLE atestados ADD COLUMN emitido_por INTEGER REFERENCES usuarios (id);
ALTER TABLE atestados ADD COLUMN apos_finalizar INTEGER NOT NULL DEFAULT 0;

UPDATE atestados SET emitido_em = data_emissao WHERE emitido_em IS NULL;

-- Declarações feitas na aba antiga (072) passam para cá (uma vez só).
INSERT INTO atestados
  (prontuario_id, paciente_id, medico_id, tipo, para, acompanhante_nome, acompanhante_documento,
   data_referencia, hora_inicio, hora_fim, data_emissao, emitido_em, emitido_por)
SELECT d.prontuario_id, d.paciente_id, d.medico_id, 'declaracao', d.para, d.acompanhante_nome,
       d.acompanhante_documento, d.data, d.hora_inicio, d.hora_fim, d.created_at, d.created_at, d.criado_por
  FROM declaracoes_comparecimento d
 WHERE NOT EXISTS (
   SELECT 1 FROM atestados a
    WHERE a.prontuario_id = d.prontuario_id AND a.tipo = 'declaracao'
      AND a.data_referencia = d.data AND a.hora_inicio = d.hora_inicio AND a.hora_fim = d.hora_fim
      AND coalesce(a.acompanhante_nome, '') = coalesce(d.acompanhante_nome, '')
 );
DELETE FROM declaracoes_comparecimento;
