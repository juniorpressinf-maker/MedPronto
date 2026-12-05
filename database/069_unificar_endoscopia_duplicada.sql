-- Unifica as duas Endoscopias (decisão do usuário, 04/12/2026): fica "Endoscopia" (código ENDO);
-- "ENDOSCOPIA" (código END) é desativada. Só age se as duas existirem com esses códigos.
-- Horários ainda não finalizados e contas EM ABERTO passam para a que fica; o fechado não muda.
CREATE TEMP TABLE _endo (keep INTEGER, dup INTEGER);
INSERT INTO _endo (keep, dup)
SELECT k.id, d.id
FROM procedimentos k, procedimentos d
WHERE k.codigo = 'ENDO' AND d.codigo = 'END'
  AND upper(trim(k.nome)) = 'ENDOSCOPIA' AND upper(trim(d.nome)) = 'ENDOSCOPIA'
  AND k.id != d.id;

-- Preços que só a duplicada tinha (ex.: UNIMED, PREFEITURA) passam para a que fica.
INSERT OR IGNORE INTO procedimento_precos (procedimento_id, convenio_id, valor_centavos, vigencia_inicio)
SELECT m.keep, pp.convenio_id, pp.valor_centavos, pp.vigencia_inicio
FROM procedimento_precos pp JOIN _endo m ON m.dup = pp.procedimento_id;

-- Horários ainda não finalizados.
UPDATE agendamento_procedimentos
SET procedimento_id = (SELECT keep FROM _endo)
WHERE procedimento_id = (SELECT dup FROM _endo)
  AND agendamento_id IN (
    SELECT id FROM agendamentos WHERE status IN ('agendado', 'presente', 'em_atendimento')
  )
  AND NOT EXISTS (
    SELECT 1 FROM agendamento_procedimentos x
    WHERE x.agendamento_id = agendamento_procedimentos.agendamento_id
      AND x.procedimento_id = (SELECT keep FROM _endo)
  );

-- Itens de contas em aberto (o valor é refeito pela tabela ao abrir a conta, se não houver pagamento).
UPDATE conta_itens
SET procedimento_id = (SELECT keep FROM _endo)
WHERE procedimento_id = (SELECT dup FROM _endo)
  AND conta_id IN (SELECT id FROM contas_atendimento WHERE status = 'em_aberto' AND fechada_em IS NULL);

UPDATE procedimentos
SET ativo = 0, nome = 'ENDOSCOPIA (duplicado — não usar)'
WHERE id = (SELECT dup FROM _endo);

DROP TABLE _endo;
