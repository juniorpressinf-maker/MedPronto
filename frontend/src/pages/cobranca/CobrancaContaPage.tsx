import { FileText, HandCoins, Receipt, Trash2, Wallet } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import "./cobranca-conta.css";
import { ContaItemExameVinculo } from "../../components/ContaItemExameVinculo";
import { ContaItemAdmissionalVinculo } from "../../components/ContaItemAdmissionalVinculo";
import { VoltarButton } from "../../components/VoltarButton";
import { ASO_TITULO_CURTO } from "../../lib/tipoAtendimento";
import {
  ApiError,
  api,
  type CobrancaContaDetalhe,
  type CobrancaConvenio,
  type CobrancaFormaPagamento,
  type CobrancaProcedimento,
  type CobrancaItemStatus,
} from "../../lib/api";
import { useAuth } from "../../lib/authContext";
import {
  formatBRL,
  formatDataBr,
  hojeIso,
  labelFormaPagamento,
  labelHoraConta,
  labelStatusCobranca,
  itemProcedimentoEhAdmissional,
  itemProcedimentoTemResultadoExame,
  somarItensConta,
  somarPagamentosConta,
} from "../../lib/cobrancaFormat";
import { parseCobrancaContaNav, navigateBackFromConta } from "../../lib/cobrancaContaNav";
import { ReceberContaDialog, paraCentavos, type PagamentoReceber } from "./ReceberContaDialog";
import {
  adicionarItemComConfirmacaoDuplicata,
  UserCancelledError,
} from "../../lib/cobrancaItemAdd";
import { useMessageBox } from "../../lib/messageBoxContext";
import { temModulo } from "../../lib/permissoes";

const STATUS_ITEM_OPCOES: CobrancaItemStatus[] = [
  "previsto",
  "solicitado",
  "realizado",
];

// Ordem do caixa (igual ao PDV): Dinheiro | PIX / Débito | Crédito / Transferência.
const FORMAS_PAGAMENTO: CobrancaFormaPagamento[] = [
  "dinheiro",
  "pix",
  "debito",
  "credito",
  "transferencia",
];

function reaisParaCentavos(valor: string): number | null {
  const c = paraCentavos(valor);
  return c < 0 ? null : c;
}

export function CobrancaContaPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const contaId = Number(id);
  const { returnTo, returnLabel } = parseCobrancaContaNav(location.state, contaId);
  const { me, permissoes } = useAuth();
  /** Veio do botão "Receber" da lista: abre a janela de receber direto. */
  const [searchParams] = useSearchParams();
  const veioParaReceber = searchParams.get("receber") === "1";
  const receberAutoFeito = useRef(false);
  const msg = useMessageBox();
  const [conta, setConta] = useState<CobrancaContaDetalhe | null>(null);
  const [convenios, setConvenios] = useState<CobrancaConvenio[]>([]);
  const [procedimentos, setProcedimentos] = useState<CobrancaProcedimento[]>([]);
  const [procSelectKey, setProcSelectKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [receberAberto, setReceberAberto] = useState(false);
  const [descontoReais, setDescontoReais] = useState("0");
  const [motivoDesconto, setMotivoDesconto] = useState("");
  const [numeroGuia, setNumeroGuia] = useState("");
  const [senhaGuia, setSenhaGuia] = useState("");
  const [autorizacaoGuia, setAutorizacaoGuia] = useState("");
  const [dataEnvioGuia, setDataEnvioGuia] = useState("");
  const [obsGuia, setObsGuia] = useState("");
  const [dataRecebimentoConvenio, setDataRecebimentoConvenio] = useState(hojeIso());
  const [obsRecebimentoConvenio, setObsRecebimentoConvenio] = useState("");
  /** Vazio = recebe o saldo inteiro. Menor que o saldo = glosa (pede motivo). */
  const [valorConvenioReais, setValorConvenioReais] = useState("");
  const [motivoGlosa, setMotivoGlosa] = useState("");

  const carregar = useCallback(async () => {
    if (!contaId) return;
    setLoading(true);
    try {
      const detalhe = await api.cobrancaContaGet(contaId);
      setConta(detalhe);
      if (detalhe.status !== "em_aberto") {
        setDescontoReais((detalhe.valor_desconto_centavos / 100).toFixed(2));
        setMotivoDesconto(detalhe.motivo_desconto ?? "");
      }
      const g = detalhe.convenio_guia;
      setNumeroGuia(g?.numero_guia ?? "");
      setSenhaGuia(g?.senha ?? "");
      setAutorizacaoGuia(g?.autorizacao ?? "");
      setDataEnvioGuia(g?.data_envio ?? "");
      setObsGuia(g?.observacao ?? "");
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Conta não encontrada");
    } finally {
      setLoading(false);
    }
  }, [contaId, msg]);

  useEffect(() => {
    void carregar();
    void api.cobrancaConveniosList(false).then(setConvenios).catch(() => undefined);
    void api.cobrancaProcedimentosList(undefined, false).then(setProcedimentos).catch(() => undefined);
  }, [carregar]);

  const editavel = conta?.status === "em_aberto";

  useEffect(() => {
    if (!veioParaReceber || receberAutoFeito.current || !conta) return;
    receberAutoFeito.current = true;
    if (conta.status === "em_aberto" && conta.itens.some((i) => i.status !== "cancelado")) {
      setReceberAberto(true);
    }
  }, [veioParaReceber, conta]);
  const itensAtivos = conta?.itens.filter((i) => i.status !== "cancelado") ?? [];
  const temItemAdmissional = itensAtivos.some(itemProcedimentoEhAdmissional);
  const temItemExame = itensAtivos.some(itemProcedimentoTemResultadoExame);
  const convenioAtual = convenios.find((c) => c.id === conta?.convenio_id);
  const ehOperadora = convenioAtual?.tipo === "operadora";
  const exigeGuiaOperadora = ehOperadora && convenioAtual.exige_guia !== 0;
  const ehAdmin = me?.perfil === "admin";
  const podeBaixaConvenio = temModulo(permissoes, "cobranca_relatorios");
  const aguardandoRepasse = conta?.status === "a_faturar_convenio";

  const descontoCentavos = reaisParaCentavos(descontoReais) ?? 0;

  const totalItensCentavos = useMemo(() => {
    if (!conta) return 0;
    if (Number.isFinite(conta.total_itens_centavos)) {
      return conta.total_itens_centavos;
    }
    return somarItensConta(itensAtivos);
  }, [conta, itensAtivos]);

  const totalPagoCentavos = useMemo(() => {
    if (!conta) return 0;
    if (Number.isFinite(conta.total_pago_centavos)) {
      return conta.total_pago_centavos;
    }
    return somarPagamentosConta(conta.pagamentos);
  }, [conta]);

  const totalLiquidoExibido = useMemo(() => {
    const desconto = editavel ? descontoCentavos : (conta?.valor_desconto_centavos ?? 0);
    return Math.max(0, totalItensCentavos - desconto);
  }, [conta, descontoCentavos, editavel, totalItensCentavos]);

  const valorReceberCentavos = useMemo(
    () => Math.max(0, totalLiquidoExibido - totalPagoCentavos),
    [totalLiquidoExibido, totalPagoCentavos],
  );

  const mudarConvenio = async (convenioId: number) => {
    if (!conta || conta.convenio_id === convenioId) return;
    const ok = await msg.confirm({
      title: "Alterar convênio?",
      message:
        "Os valores dos itens não cancelados serão recalculados pela tabela de preços.",
      confirmLabel: "Alterar",
    });
    if (!ok) return;
    setBusy(true);
    try {
      setConta(await api.cobrancaContaUpdate(conta.id, { convenio_id: convenioId }));
      void msg.success("Convênio atualizado.");
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro");
    } finally {
      setBusy(false);
    }
  };

  const incluirItem = async (procedimentoId: number) => {
    if (!conta) return;
    setBusy(true);
    try {
      if (conta.agendamento_id) {
        setConta(
          await api.cobrancaContaItemAdd(conta.id, {
            procedimento_id: procedimentoId,
            status: "previsto",
          }),
        );
      } else {
        setConta(
          await adicionarItemComConfirmacaoDuplicata(
            msg.confirm,
            conta.id,
            { procedimento_id: procedimentoId, status: "solicitado" },
            {
              conta,
              procedimentoNome: procedimentos.find((p) => p.id === procedimentoId)?.nome,
            },
          ),
        );
      }
      setProcSelectKey((k) => k + 1);
    } catch (e) {
      if (e instanceof UserCancelledError) return;
      void msg.error(e instanceof ApiError ? e.message : "Erro ao incluir");
    } finally {
      setBusy(false);
    }
  };

  const removerItem = async (itemId: number) => {
    if (!conta) return;
    const ok = await msg.confirm({
      title: "Remover item?",
      message: "O item será removido da cobrança desta conta.",
      confirmLabel: "Remover",
    });
    if (!ok) return;
    setBusy(true);
    try {
      setConta(await api.cobrancaContaItemCancelar(conta.id, itemId));
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao remover");
    } finally {
      setBusy(false);
    }
  };

  const mudarStatusItem = async (itemId: number, status: CobrancaItemStatus) => {
    if (!conta) return;
    setBusy(true);
    try {
      setConta(await api.cobrancaContaItemPatch(conta.id, itemId, { status }));
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro");
    } finally {
      setBusy(false);
    }
  };

  // Tudo do recebimento (desconto, motivo, formas de pagamento) fica na janela.
  const receberConta = () => {
    if (!conta) return;
    setReceberAberto(true);
  };

  const concluirRecebimento = async (pagamentos: PagamentoReceber[]) => {
    if (!conta) return;
    setBusy(true);
    try {
      setConta(
        await api.cobrancaContaReceber(conta.id, {
          valor_desconto_centavos: descontoCentavos,
          motivo_desconto: descontoCentavos > 0 ? motivoDesconto : null,
          pagamentos: pagamentos.length ? pagamentos : undefined,
        }),
      );
      setReceberAberto(false);
      navigateBackFromConta(navigate, returnTo, conta.id);
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao receber conta");
    } finally {
      setBusy(false);
    }
  };

  const faturarConvenio = async () => {
    if (!conta) return;
    if (exigeGuiaOperadora && !numeroGuia.trim()) {
      void msg.error("Informe o número da guia");
      return;
    }
    const ok = await msg.confirm({
      title: exigeGuiaOperadora ? "Faturar convênio?" : "Encerrar para faturamento mensal?",
      message: exigeGuiaOperadora
        ? "A conta será fechada como a faturar, sem pagamento em dinheiro."
        : "A conta entra no relatório mensal do convênio. Não é necessário número de guia por atendimento.",
      confirmLabel: exigeGuiaOperadora ? "Faturar" : "Encerrar",
    });
    if (!ok) return;
    setBusy(true);
    try {
      setConta(
        await api.cobrancaContaFechar(conta.id, {
          modo: "convenio",
          convenio_guia: exigeGuiaOperadora
            ? {
                numero_guia: numeroGuia.trim(),
                senha: senhaGuia.trim() || null,
                autorizacao: autorizacaoGuia.trim() || null,
                data_envio: dataEnvioGuia.trim() || null,
                observacao: obsGuia.trim() || null,
              }
            : {
                observacao: obsGuia.trim() || null,
              },
        }),
      );
      navigateBackFromConta(navigate, returnTo, conta.id);
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao faturar");
    } finally {
      setBusy(false);
    }
  };

  const saldoConvenio = conta?.saldo_pendente_centavos ?? 0;
  const valorConvenioCentavos = valorConvenioReais.trim()
    ? (reaisParaCentavos(valorConvenioReais) ?? 0)
    : saldoConvenio;
  const glosaConvenio = Math.max(0, saldoConvenio - valorConvenioCentavos);

  const receberConvenioConta = async () => {
    if (!conta) return;
    if (valorConvenioCentavos <= 0 || valorConvenioCentavos > saldoConvenio) {
      void msg.error(`Informe um valor entre R$ 0,01 e ${formatBRL(saldoConvenio)}.`);
      return;
    }
    if (glosaConvenio > 0 && motivoGlosa.trim().length < 3) {
      void msg.error(`O convênio pagou ${formatBRL(glosaConvenio)} a menos — informe o motivo da glosa.`);
      return;
    }
    const ok = await msg.confirm({
      title: "Registrar recebimento do convênio?",
      message: `Valor: ${formatBRL(valorConvenioCentavos)}${
        glosaConvenio > 0 ? `\nGlosa: ${formatBRL(glosaConvenio)}` : ""
      }\nData do crédito: ${formatDataBr(dataRecebimentoConvenio)}`,
      confirmLabel: "Registrar",
    });
    if (!ok) return;
    setBusy(true);
    try {
      setConta(
        await api.cobrancaContaReceberConvenio(conta.id, {
          data_recebimento: dataRecebimentoConvenio,
          observacao: obsRecebimentoConvenio.trim() || undefined,
          valor_centavos: valorConvenioCentavos,
          motivo_glosa: glosaConvenio > 0 ? motivoGlosa.trim() : undefined,
        }),
      );
      navigateBackFromConta(navigate, returnTo, conta.id);
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao registrar recebimento");
    } finally {
      setBusy(false);
    }
  };

  /** Cortesia: fecha a conta sem cobrar (desconto = total), com motivo. */
  const isentarConta = async () => {
    if (!conta) return;
    const motivo = await msg.prompt({
      title: "Isentar esta conta?",
      message: "A conta fecha sem cobrança (cortesia). O motivo fica registrado.",
      inputLabel: "Motivo (obrigatório)",
      placeholder: "Ex.: retorno sem custo / cortesia do médico",
      minLength: 3,
      confirmLabel: "Isentar",
      cancelLabel: "Voltar",
    });
    if (!motivo) return;
    setBusy(true);
    try {
      setConta(await api.cobrancaContaFechar(conta.id, { modo: "isento", motivo }));
      void msg.success("Conta isenta.");
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao isentar");
    } finally {
      setBusy(false);
    }
  };

  const reabrirConta = async () => {
    if (!conta) return;
    const ok = await msg.confirm({
      title: "Reabrir conta?",
      message:
        "A conta voltará ao status em aberto. Os valores dos itens já lançados ficam como estão (a tabela de preços atual não muda esta conta).",
      confirmLabel: "Reabrir",
    });
    if (!ok) return;
    setBusy(true);
    try {
      setConta(await api.cobrancaContaReabrir(conta.id));
      setDescontoReais("0");
      setMotivoDesconto("");
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao reabrir");
    } finally {
      setBusy(false);
    }
  };

  const cancelarConta = async () => {
    if (!conta) return;
    const motivo = await msg.prompt({
      title: "Cancelar esta conta?",
      message: "A conta sai do caixa. Use só para conta lançada por engano, sem pagamento.",
      inputLabel: "Motivo (obrigatório)",
      placeholder: "Ex.: conta aberta para o paciente errado",
      minLength: 3,
      confirmLabel: "Cancelar conta",
      cancelLabel: "Voltar",
    });
    if (!motivo) return;
    setBusy(true);
    try {
      setConta(await api.cobrancaContaCancelar(conta.id, motivo));
      void msg.success("Conta cancelada.");
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao cancelar conta");
    } finally {
      setBusy(false);
    }
  };

  const estornarPagamento = async (pagamentoId: number, valor: number) => {
    if (!conta) return;
    const motivo = await msg.prompt({
      title: `Estornar pagamento de ${formatBRL(valor)}?`,
      message: "O valor volta a ficar pendente na conta. Fica registrado no log de auditoria.",
      inputLabel: "Motivo (obrigatório)",
      placeholder: "Ex.: lançado em duplicidade",
      minLength: 3,
      confirmLabel: "Estornar",
      cancelLabel: "Voltar",
    });
    if (!motivo) return;
    setBusy(true);
    try {
      setConta(await api.cobrancaContaEstornarPagamento(conta.id, pagamentoId, motivo));
      void msg.success("Pagamento estornado.");
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao estornar");
    } finally {
      setBusy(false);
    }
  };

  if (loading || !conta) {
    return <p className="text-sm text-[var(--muted)] pt-2">Carregando conta…</p>;
  }

  const hojeLocal = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  })();
  const podeEstornar = (p: { forma: string; registrado_em: string }) =>
    editavel && ehAdmin && p.forma !== "repasse_convenio" && p.registrado_em.slice(0, 10) === hojeLocal;
  const podeCancelarConta =
    editavel &&
    conta.pagamentos.length === 0 &&
    (!conta.agendamento_id ||
      conta.agendamento_status === "cancelado" ||
      conta.agendamento_status === "nao_compareceu");

  const descontoExibido = editavel ? descontoCentavos : (conta?.valor_desconto_centavos ?? 0);
  /** Colunas antes do Subtotal (o rodapé "Total" fica alinhado com ele). */
  const colsAntesSubtotal = 4 + (temItemExame ? 1 : 0) + (temItemAdmissional ? 1 : 0);
  /** "2026-12-09 16:36:24" → "09/12/2026 16:36" */
  const dataHoraBr = (v: string) =>
    v && v.length >= 16 ? `${formatDataBr(v.slice(0, 10))} ${v.slice(11, 16)}` : v;

  // Etapa atual: ① conferir itens → ② receber/faturar → ③ fechada.
  // Conta fechada = as três etapas concluídas (tudo verde).
  const passo = !editavel ? 4 : itensAtivos.length ? 2 : 1;
  const situacaoClasse = `cb-situacao cb-situacao--${conta.status}`;

  return (
    <div className="cobranca-conta-page cb-conta w-full max-w-6xl min-w-0 space-y-4 pt-2 pb-8">
      {receberAberto && conta ? (
        <ReceberContaDialog
          valorCentavos={valorReceberCentavos}
          totalItensCentavos={totalItensCentavos}
          descontoReais={descontoReais}
          onDescontoReais={setDescontoReais}
          motivoDesconto={motivoDesconto}
          onMotivoDesconto={setMotivoDesconto}
          formas={FORMAS_PAGAMENTO}
          atendimentoEmAndamento={["agendado", "presente", "em_atendimento"].includes(
            conta.agendamento_status ?? "",
          )}
          busy={busy}
          onConfirmar={(p) => void concluirRecebimento(p)}
          onFechar={() => {
            // Cancelou: o desconto digitado na janela não foi gravado — volta ao salvo na conta.
            setDescontoReais(((conta.valor_desconto_centavos ?? 0) / 100).toFixed(2));
            setMotivoDesconto(conta.motivo_desconto ?? "");
            setReceberAberto(false);
            // Veio do "Receber" da lista e desistiu: volta para a lista.
            if (veioParaReceber) navigateBackFromConta(navigate, returnTo, conta.id);
          }}
        />
      ) : null}
      <VoltarButton
        className="btn btn-secondary btn-sm"
        onClick={() => navigateBackFromConta(navigate, returnTo, conta.id)}
      >
        {returnLabel}
      </VoltarButton>

      {/* Cabeçalho: quem, quando, convênio, situação e o valor que importa agora */}
      <section className="est-card cb-cabecalho">
        <div className="min-w-0">
          <h3 className="cb-cabecalho__nome">{conta.paciente_nome}</h3>
          <p className="cb-cabecalho__sub">
            {formatDataBr(conta.data)}
            {conta.agendamento_id ? ` · ${labelHoraConta(conta.agendamento_hora)}` : " · Avulso"}
          </p>
          <label className="cb-cabecalho__convenio">
            <span>Convênio</span>
            <select
              className="legacy-input"
              disabled={!editavel || busy}
              value={conta.convenio_id ?? ""}
              onChange={(e) => void mudarConvenio(Number(e.target.value))}
            >
              {convenios.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nome}
                </option>
              ))}
            </select>
          </label>
        </div>
        <span className={situacaoClasse}>{labelStatusCobranca(conta.status)}</span>
        <div className="cb-cabecalho__total">
          <span>{editavel ? "Saldo a receber" : "Total recebido"}</span>
          <strong className={editavel ? "cb-valor--saldo" : "cb-valor--ok"}>
            {formatBRL(editavel ? valorReceberCentavos : totalPagoCentavos)}
          </strong>
        </div>
      </section>

      {/* Etapas */}
      <ol className="cb-passos" aria-label="Etapas da conta">
        {["Conferir itens", "Receber ou faturar", "Conta fechada"].map((t, i) => (
          <li
            key={t}
            className={`cb-passo${passo > i + 1 ? " cb-passo--feito" : ""}${passo === i + 1 ? " cb-passo--atual" : ""}`}
          >
            <span className="cb-passo__n">{passo > i + 1 ? "✓" : i + 1}</span>
            {t}
          </li>
        ))}
      </ol>

      {/* ① Itens */}
      <section className="est-card p-0 min-w-0">
        <div className="cb-card__topo">
          <h4 className="cb-card__titulo">
            <span className="cb-card__n">1</span>
            <Receipt className="h-4 w-4" aria-hidden /> Itens de cobrança
          </h4>
          {editavel ? (
            <select
              key={procSelectKey}
              className="legacy-input min-w-[12rem]"
              disabled={busy}
              defaultValue=""
              onChange={(e) => {
                const pid = e.target.value ? Number(e.target.value) : 0;
                if (pid) void incluirItem(pid);
              }}
            >
              <option value="">+ Adicionar procedimento…</option>
              {procedimentos
                .filter((p) => {
                  if (!conta.agendamento_id) return true;
                  return !itensAtivos.some((i) => i.procedimento_id === p.id);
                })
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.nome}
                  </option>
                ))}
            </select>
          ) : null}
        </div>

        <div className="p-4 min-w-0">
          {itensAtivos.length === 0 ? (
            <p className="text-sm text-amber-900 m-0">
              Nenhum procedimento na conta. Inclua itens antes de receber ou faturar — o valor
              vem dos procedimentos, não só do convênio.
            </p>
          ) : (
            <div className="dup-table-wrap min-w-0">
              <table className="data-table cobranca-conta-itens">
                <thead>
                  <tr>
                    <th>Procedimento</th>
                    <th>Status</th>
                    {temItemExame ? <th>Resultado</th> : null}
                    {temItemAdmissional ? <th>{ASO_TITULO_CURTO}</th> : null}
                    <th className="text-right cobranca-conta-num">Qtd</th>
                    <th className="text-right cobranca-conta-num">Valor</th>
                    <th className="text-right cobranca-conta-num">Subtotal</th>
                    {editavel ? <th className="w-10" aria-label="Ações" /> : null}
                  </tr>
                </thead>
                <tbody>
                  {itensAtivos.map((item) => (
                    <tr key={item.id}>
                      <td>{item.procedimento_nome ?? "—"}</td>
                      <td>
                        {editavel ? (
                          <select
                            className="legacy-input text-sm py-0.5"
                            value={item.status}
                            disabled={busy}
                            onChange={(e) =>
                              void mudarStatusItem(
                                item.id,
                                e.target.value as CobrancaItemStatus,
                              )
                            }
                          >
                            {STATUS_ITEM_OPCOES.map((s) => (
                              <option key={s} value={s}>
                                {labelStatusCobranca(s)}
                              </option>
                            ))}
                          </select>
                        ) : (
                          labelStatusCobranca(item.status)
                        )}
                      </td>
                      {temItemExame ? (
                        <td>
                          {itemProcedimentoTemResultadoExame(item) ? (
                            <ContaItemExameVinculo
                              contaId={conta.id}
                              itemId={item.id}
                              pacienteId={conta.paciente_id}
                              pacienteNome={conta.paciente_nome ?? ""}
                              exameAnexoId={item.exame_anexo_id ?? null}
                              exameNome={item.exame_nome ?? null}
                              editavel={false}
                              onContaAtualizada={setConta}
                              compact
                            />
                          ) : (
                            <span className="text-xs text-[var(--muted)]">—</span>
                          )}
                        </td>
                      ) : null}
                      {temItemAdmissional ? (
                        <td>
                          {itemProcedimentoEhAdmissional(item) ? (
                            <ContaItemAdmissionalVinculo
                              contaId={conta.id}
                              itemId={item.id}
                              admissionalId={item.admissional_id ?? null}
                              admissionalStatus={item.admissional_status ?? null}
                              admissionalConclusao={item.admissional_conclusao ?? null}
                              admissionalMedicoNome={item.admissional_medico_nome ?? null}
                              editavel={editavel}
                              onContaAtualizada={setConta}
                              compact
                            />
                          ) : (
                            <span className="text-[var(--muted)]">—</span>
                          )}
                        </td>
                      ) : null}
                      <td className="text-right cobranca-conta-num">{item.quantidade}</td>
                      <td className="text-right cobranca-conta-num">
                        {formatBRL(item.valor_centavos)}
                      </td>
                      <td className="text-right font-medium cobranca-conta-num">
                        {formatBRL(item.valor_centavos * item.quantidade)}
                      </td>
                      {editavel ? (
                        <td className="text-right">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm px-2"
                            disabled={busy}
                            aria-label={`Remover ${item.procedimento_nome ?? "item"}`}
                            title="Remover item"
                            onClick={() => void removerItem(item.id)}
                          >
                            <Trash2 className="h-4 w-4" aria-hidden />
                          </button>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={colsAntesSubtotal} className="text-right font-semibold">
                      Total itens
                    </td>
                    <td className="text-right font-bold">
                      {formatBRL(totalItensCentavos)}
                    </td>
                    {editavel ? <td /> : null}
                  </tr>
                  {descontoExibido > 0 ? (
                    <tr>
                      <td colSpan={colsAntesSubtotal} className="text-right text-[var(--muted)]">
                        Desconto
                      </td>
                      <td className="text-right text-red-700">
                        − {formatBRL(descontoExibido)}
                      </td>
                      {editavel ? <td /> : null}
                    </tr>
                  ) : null}
                  <tr>
                    <td colSpan={colsAntesSubtotal} className="text-right font-semibold">
                      Total líquido
                    </td>
                    <td className="text-right font-bold text-green-800">
                      {formatBRL(totalLiquidoExibido)}
                    </td>
                    {editavel ? <td /> : null}
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

        </div>
      </section>

      {/* ② Receber ou faturar (só com a conta em aberto) */}
      {editavel ? (
        <section className="est-card cb-acao">
          <h4 className="cb-card__titulo">
            <span className="cb-card__n">2</span>
            <HandCoins className="h-4 w-4" aria-hidden /> Pagamento na recepção
          </h4>
          {(conta.saldo_credor_centavos ?? 0) > 0 ? (
            <div className="cb-aviso">
              Pago a mais: <strong>{formatBRL(conta.saldo_credor_centavos ?? 0)}</strong> acima do valor da
              conta — devolva ao paciente ou ajuste os itens.
            </div>
          ) : null}
          <div className="cb-acao__linha">
            <p className="cb-acao__texto">
              Desconto, várias formas (Pix, cartão, dinheiro com troco…) e recebimento parcial — tudo na
              mesma janela.
              {ehOperadora
                ? " Se o paciente paga à vista (ex.: desconto da prefeitura), receba aqui; para faturar o convênio, use o bloco abaixo."
                : ""}
            </p>
            <div className="cb-acao__valor">
              <span>Valor a receber</span>
              <strong>{formatBRL(valorReceberCentavos)}</strong>
            </div>
            <button
              type="button"
              className="btn btn-primary cb-btn-receber"
              disabled={busy || itensAtivos.length === 0}
              onClick={receberConta}
            >
              <HandCoins className="h-5 w-5" aria-hidden /> Receber conta
            </button>
          </div>
          {itensAtivos.length === 0 ? (
            <p className="text-sm text-amber-900 m-0">Inclua os itens (etapa 1) antes de receber.</p>
          ) : null}
          {conta.pagamentos.length === 0 && itensAtivos.length > 0 ? (
            <button type="button" className="cb-link" disabled={busy} onClick={() => void isentarConta()}>
              Isentar (cortesia, sem cobrança)…
            </button>
          ) : null}
          {editavel && ehOperadora ? (
            <div className="cb-faturar">
              <h5 className="cb-faturar__titulo">
                <FileText className="h-4 w-4" aria-hidden />
                {exigeGuiaOperadora
                  ? "Ou faturar o convênio (paciente não paga na recepção)"
                  : "Ou encaminhar para faturamento mensal"}
              </h5>
              {!exigeGuiaOperadora ? (
                <p className="text-sm text-[var(--muted)] m-0">
                  Use só se o paciente não pagar na recepção. A conta entra no relatório
                  mensal do convênio, sem número de guia por atendimento.
                </p>
              ) : null}
              {exigeGuiaOperadora ? (
                <div className="flex flex-wrap gap-3 items-end">
                  <label className="text-sm">
                    <span className="font-medium block mb-1">Nº guia *</span>
                    <input
                      type="text"
                      className="legacy-input w-36"
                      maxLength={100}
                      disabled={busy}
                      value={numeroGuia}
                      onChange={(e) => setNumeroGuia(e.target.value)}
                    />
                  </label>
                  <label className="text-sm">
                    <span className="font-medium block mb-1">Senha</span>
                    <input
                      type="text"
                      className="legacy-input w-28"
                      maxLength={100}
                      disabled={busy}
                      value={senhaGuia}
                      onChange={(e) => setSenhaGuia(e.target.value)}
                    />
                  </label>
                  <label className="text-sm">
                    <span className="font-medium block mb-1">Autorização</span>
                    <input
                      type="text"
                      className="legacy-input w-32"
                      maxLength={100}
                      disabled={busy}
                      value={autorizacaoGuia}
                      onChange={(e) => setAutorizacaoGuia(e.target.value)}
                    />
                  </label>
                  <label className="text-sm">
                    <span className="font-medium block mb-1">Data envio</span>
                    <input
                      type="date"
                      className="legacy-input"
                      disabled={busy}
                      value={dataEnvioGuia}
                      onChange={(e) => setDataEnvioGuia(e.target.value)}
                    />
                  </label>
                  <label className="text-sm flex-1 min-w-[10rem]">
                    <span className="font-medium block mb-1">Observação</span>
                    <input
                      type="text"
                      className="legacy-input w-full"
                      maxLength={500}
                      disabled={busy}
                      value={obsGuia}
                      onChange={(e) => setObsGuia(e.target.value)}
                    />
                  </label>
                </div>
              ) : (
                <label className="text-sm block max-w-xl">
                  <span className="font-medium block mb-1">Observação (opcional)</span>
                  <input
                    type="text"
                    className="legacy-input w-full"
                    maxLength={500}
                    disabled={busy}
                    placeholder="Ex.: folha de autorização da prefeitura"
                    value={obsGuia}
                    onChange={(e) => setObsGuia(e.target.value)}
                  />
                </label>
              )}
              <button
                type="button"
                className="btn btn-secondary"
                disabled={
                  busy ||
                  itensAtivos.length === 0 ||
                  (exigeGuiaOperadora && !numeroGuia.trim())
                }
                onClick={() => void faturarConvenio()}
              >
                {exigeGuiaOperadora ? "Faturar convênio" : "Encerrar para faturamento mensal"}
              </button>
            </div>
          ) : null}

        </section>
      ) : null}

      {/* Conta fechada: repasse do convênio, glosa e dados da guia */}
      {!editavel ? (
        <section className="est-card cb-acao">
          <h4 className="cb-card__titulo">
            <span className="cb-card__n">3</span>
            <FileText className="h-4 w-4" aria-hidden /> {labelStatusCobranca(conta.status)}
          </h4>
          {(conta.glosa_centavos ?? 0) > 0 ? (
            <div className="cb-aviso">
              Glosa do convênio: <strong>{formatBRL(conta.glosa_centavos ?? 0)}</strong>
              {conta.glosa_motivo ? ` — ${conta.glosa_motivo}` : ""}
            </div>
          ) : null}
          {(conta.saldo_credor_centavos ?? 0) > 0 ? (
            <div className="cb-aviso">
              Pago a mais: <strong>{formatBRL(conta.saldo_credor_centavos ?? 0)}</strong> acima do valor da conta.
            </div>
          ) : null}
          {conta.status === "isento" && conta.motivo_desconto ? (
            <p className="text-sm m-0">Isenta: {conta.motivo_desconto}</p>
          ) : null}
          {!editavel && aguardandoRepasse && ehOperadora && podeBaixaConvenio ? (
            <div className="space-y-3">
              <p className="text-sm font-medium m-0">Recebimento do convênio</p>
              <p className="text-sm text-[var(--muted)] m-0">
                Registre quando o repasse cair na conta (etapa financeira, após o faturamento).
              </p>
              <div className="flex flex-wrap gap-3 items-end">
                <label className="text-sm">
                  <span className="font-medium block mb-1">Data do crédito *</span>
                  <input
                    type="date"
                    className="legacy-input"
                    disabled={busy}
                    value={dataRecebimentoConvenio}
                    max={hojeIso()}
                    onChange={(e) => setDataRecebimentoConvenio(e.target.value)}
                  />
                </label>
                <label className="text-sm">
                  <span className="font-medium block mb-1">Valor recebido (R$)</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    className="legacy-input w-32"
                    disabled={busy}
                    placeholder={(saldoConvenio / 100).toFixed(2).replace(".", ",")}
                    value={valorConvenioReais}
                    onChange={(e) => setValorConvenioReais(e.target.value)}
                  />
                </label>
                <label className="text-sm flex-1 min-w-[12rem]">
                  <span className="font-medium block mb-1">Observação</span>
                  <input
                    type="text"
                    className="legacy-input w-full"
                    maxLength={500}
                    disabled={busy}
                    placeholder="Ex.: Repasse mar/2026"
                    value={obsRecebimentoConvenio}
                    onChange={(e) => setObsRecebimentoConvenio(e.target.value)}
                  />
                </label>
              </div>
              {glosaConvenio > 0 ? (
                <label className="text-sm block">
                  <span className="font-medium block mb-1 text-amber-900">
                    Glosa de {formatBRL(glosaConvenio)} — motivo *
                  </span>
                  <input
                    type="text"
                    className="legacy-input w-full"
                    maxLength={500}
                    disabled={busy}
                    placeholder="Ex.: procedimento glosado por falta de autorização"
                    value={motivoGlosa}
                    onChange={(e) => setMotivoGlosa(e.target.value)}
                  />
                </label>
              ) : null}
              <p className="text-sm m-0">
                A receber: <strong>{formatBRL(saldoConvenio)}</strong>
                {conta.total_pago_centavos > 0
                  ? ` (já descontado ${formatBRL(conta.total_pago_centavos)} pago pelo paciente)`
                  : ""}{" "}
                · Repasse convênio
              </p>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void receberConvenioConta()}
              >
                Registrar recebimento do convênio
              </button>
            </div>
          ) : null}

          {!editavel && ehOperadora && (conta.convenio_guia?.numero_guia || conta.convenio_guia?.observacao) ? (
            <div className="space-y-1 text-sm">
              <p className="font-medium m-0">
                {conta.convenio_guia?.numero_guia ? "Guia convênio" : "Faturamento mensal"}
              </p>
              {conta.convenio_guia?.numero_guia ? (
                <p className="m-0">
                  <span className="text-[var(--muted)]">Nº guia </span>
                  {conta.convenio_guia.numero_guia}
                </p>
              ) : null}
              {conta.convenio_guia.senha ? (
                <p className="m-0">
                  <span className="text-[var(--muted)]">Senha </span>
                  {conta.convenio_guia.senha}
                </p>
              ) : null}
              {conta.convenio_guia.autorizacao ? (
                <p className="m-0">
                  <span className="text-[var(--muted)]">Autorização </span>
                  {conta.convenio_guia.autorizacao}
                </p>
              ) : null}
              {conta.convenio_guia.data_envio ? (
                <p className="m-0">
                  <span className="text-[var(--muted)]">Data envio </span>
                  {formatDataBr(conta.convenio_guia.data_envio)}
                </p>
              ) : null}
              {conta.convenio_guia.observacao ? (
                <p className="m-0 text-[var(--muted)]">{conta.convenio_guia.observacao}</p>
              ) : null}
            </div>
          ) : null}

        </section>
      ) : null}

      {/* Pagamentos recebidos */}
      {conta.pagamentos.length > 0 ? (
        <section className="est-card p-4">
          <h4 className="cb-card__titulo mb-2">
            <Wallet className="h-4 w-4" aria-hidden /> Pagamentos recebidos
          </h4>
            <div>
              <div className="dup-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Forma</th>
                      <th className="text-right">Valor</th>
                      <th>Registrado em</th>
                      {editavel && ehAdmin ? <th className="w-24" aria-label="Ações" /> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {conta.pagamentos.map((p) => (
                      <tr key={p.id}>
                        <td>{labelFormaPagamento(p.forma)}</td>
                        <td className="text-right font-medium">{formatBRL(p.valor_centavos)}</td>
                        <td className="text-sm text-[var(--muted)]">{dataHoraBr(p.registrado_em)}</td>
                        {editavel && ehAdmin ? (
                          <td className="text-right">
                            {podeEstornar(p) ? (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={busy}
                                title="Estorna pagamento lançado hoje por engano"
                                onClick={() => void estornarPagamento(p.id, p.valor_centavos)}
                              >
                                Estornar
                              </button>
                            ) : null}
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {conta.motivo_desconto ? (
                <p className="text-sm text-[var(--muted)] m-0 mt-2">
                  Desconto: {formatBRL(conta.valor_desconto_centavos)} — {conta.motivo_desconto}
                </p>
              ) : null}
            </div>
        </section>
      ) : null}

      {conta.estornos && conta.estornos.length > 0 ? (
        <div className="est-card p-4">
          <p className="text-sm font-medium m-0 mb-2">Pagamentos estornados</p>
          <div className="dup-table-wrap">
            <table className="data-table data-table--compact">
              <thead>
                <tr>
                  <th>Forma</th>
                  <th className="text-right">Valor</th>
                  <th>Lançado em</th>
                  <th>Estornado em</th>
                  <th>Por</th>
                  <th>Motivo</th>
                </tr>
              </thead>
              <tbody>
                {conta.estornos.map((e) => (
                  <tr key={e.id} className="text-[var(--muted)]">
                    <td>{labelFormaPagamento(e.forma)}</td>
                    <td className="text-right line-through">{formatBRL(e.valor_centavos)}</td>
                    <td className="text-sm">{dataHoraBr(e.registrado_em)}</td>
                    <td className="text-sm">{dataHoraBr(e.estornado_em)}</td>
                    <td className="text-sm">{e.estornado_por_nome ?? "—"}</td>
                    <td className="text-sm">{e.motivo}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {!editavel && ehAdmin ? (
        <button
          type="button"
          // Conta paga: verde, igual aos outros botões de conta paga
          className={conta.status === "pago" ? "btn btn-cobranca-paga" : "btn btn-secondary"}
          disabled={busy || conta.status === "cancelada"}
          onClick={() => void reabrirConta()}
        >
          Reabrir conta (admin)
        </button>
      ) : null}

      {podeCancelarConta ? (
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          title="Conta lançada por engano, sem pagamento"
          onClick={() => void cancelarConta()}
        >
          Cancelar conta
        </button>
      ) : null}
    </div>
  );
}
