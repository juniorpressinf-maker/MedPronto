-- Unifica convênio "PARTICULAR" criado à mão (duplicado do "Particular" do sistema, id 1).
-- Genérico: qualquer convênio ativo cujo nome seja "particular" (sem diferença de maiúsculas/espaços)
-- e que não seja o id 1. Horários e contas EM ABERTO passam para o "Particular" (id 1);
-- contas já fechadas ficam como estão (histórico). O duplicado é desativado e renomeado.

-- Preços que só o duplicado tinha vão para o Particular (não sobrescreve preço existente).
INSERT OR IGNORE INTO procedimento_precos (procedimento_id, convenio_id, valor_centavos, vigencia_inicio)
SELECT pp.procedimento_id, 1, pp.valor_centavos, pp.vigencia_inicio
FROM procedimento_precos pp
JOIN convenios c ON c.id = pp.convenio_id
WHERE c.id != 1 AND upper(trim(c.nome)) = 'PARTICULAR'
  AND EXISTS (SELECT 1 FROM convenios WHERE id = 1);

-- Horários (o gatilho trg_agend_convenio_sync_conta_upd acompanha a conta aberta).
UPDATE agendamentos SET convenio_id = 1
WHERE convenio_id IN (SELECT id FROM convenios WHERE id != 1 AND upper(trim(nome)) = 'PARTICULAR')
  AND EXISTS (SELECT 1 FROM convenios WHERE id = 1);

-- Contas avulsas (sem horário) ainda abertas.
UPDATE contas_atendimento SET convenio_id = 1
WHERE status = 'em_aberto'
  AND convenio_id IN (SELECT id FROM convenios WHERE id != 1 AND upper(trim(nome)) = 'PARTICULAR')
  AND EXISTS (SELECT 1 FROM convenios WHERE id = 1);

UPDATE convenios
SET ativo = 0, nome = 'PARTICULAR (duplicado — não usar)'
WHERE id != 1 AND upper(trim(nome)) = 'PARTICULAR'
  AND EXISTS (SELECT 1 FROM convenios WHERE id = 1);
