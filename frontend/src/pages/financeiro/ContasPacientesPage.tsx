import { ChevronDown, ChevronRight, ExternalLink, HandCoins, RefreshCw, Search, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { DataIsoInput } from "../../components/DataIsoInput";
import { PageHeader } from "../../components/PageHeader";
import "../../financeiro.css";
import "./contas-pacientes.css";
import {
  ApiError,
  api,
  financeiroPacientes,
  type CobrancaContaDetalhe,
  type CobrancaFormaPagamento,
  type ExtratoPacienteFin,
  type FiltroFinanceiro,
  type LinhaContaFin,
  type LinhaPacienteFin,
  type SituacaoFinanceiro,
  type TotaisFin,
} from "../../lib/api";
import { cobrancaReturnPath, linkCobrancaConta } from "../../lib/cobrancaContaNav";
import { formatBRL, formatDataBr, labelFormaPagamento, labelStatusCobranca } from "../../lib/cobrancaFormat";
import { useMessageBox } from "../../lib/messageBoxContext";
import { SortableTh, useTableSort } from "../../lib/useTableSort";
import { ReceberContaDialog, paraCentavos, type PagamentoReceber } from "../cobranca/ReceberContaDialog";
import { useTableRowNavScroll } from "../../lib/useTableRowNavScroll";

const HINT = "Clique no paciente para ver o extrato ao lado";

// Ordem do caixa (igual à tela da conta): Dinheiro | PIX / Débito | Crédito / Transferência.
const FORMAS_PAGAMENTO: CobrancaFormaPagamento[] = ["dinheiro", "pix", "debito", "credito", "transferencia"];

function cmpTexto(a: string | null | undefined, b: string | null | undefined) {
  return (a ?? "").localeCompare(b ?? "", "pt-BR");
}
function cmpNum(a: number, b: number) {
  return a - b;
}

function SituacaoFin({ c }: { c: LinhaContaFin }) {
  if (c.vencido) {
    return <span className="dup-situacao dup-situacao--vencida">Vencido{c.dias_atraso ? ` · ${c.dias_atraso}d` : ""}</span>;
  }
  if (c.status === "pago") return <span className="dup-situacao dup-situacao--recebida">Pago</span>;
  if (c.status === "a_faturar_convenio") return <span className="dup-situacao dup-situacao--hoje">A faturar</span>;
  return <span className="dup-situacao dup-situacao--a_vencer">{labelStatusCobranca(c.status)}</span>;
}

/** Abre a tela completa da conta (incluir itens, faturar convênio, isentar…). Volta para cá. */
function useAbrirContaCompleta(voltar: string) {
  const navigate = useNavigate();
  return (c: LinhaContaFin) => {
    const sep = voltar.includes("?") ? "&" : "?";
    navigate(linkCobrancaConta(c.id, `${voltar}${sep}conta=${c.id}`, "Voltar às contas de pacientes"));
  };
}

/** Conta aberta no extrato: itens, pagamentos e "Receber" ali mesmo (sem trocar de tela). */
function DetalheContaInline({
  contaId,
  onAbrirCompleta,
  onMudou,
}: {
  contaId: number;
  onAbrirCompleta: () => void;
  onMudou: () => void;
}) {
  const msg = useMessageBox();
  const [conta, setConta] = useState<CobrancaContaDetalhe | null>(null);
  const [receber, setReceber] = useState(false);
  const [descontoReais, setDescontoReais] = useState("0");
  const [motivoDesconto, setMotivoDesconto] = useState("");
  const [busy, setBusy] = useState(false);

  const carregar = useCallback(async () => {
    try {
      const c = await api.cobrancaContaGet(contaId);
      setConta(c);
      setDescontoReais(((c.valor_desconto_centavos ?? 0) / 100).toFixed(2));
      setMotivoDesconto(c.motivo_desconto ?? "");
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao abrir a conta");
    }
  }, [contaId, msg]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  if (!conta) return <p className="cp-detalhe__vazio">Carregando conta…</p>;

  const itens = conta.itens.filter((i) => i.status !== "cancelado");
  const aberta = conta.status === "em_aberto";
  const desconto = aberta ? Math.max(0, paraCentavos(descontoReais)) : (conta.valor_desconto_centavos ?? 0);
  const valorReceber = Math.max(0, conta.total_itens_centavos - desconto - conta.total_pago_centavos);

  const concluir = async (pagamentos: PagamentoReceber[]) => {
    setBusy(true);
    try {
      await api.cobrancaContaReceber(conta.id, {
        valor_desconto_centavos: desconto,
        motivo_desconto: desconto > 0 ? motivoDesconto : null,
        pagamentos: pagamentos.length ? pagamentos : undefined,
      });
      setReceber(false);
      void msg.success("Recebimento registrado.");
      await carregar();
      onMudou();
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao receber");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cp-detalhe">
      {receber ? (
        <ReceberContaDialog
          valorCentavos={valorReceber}
          totalItensCentavos={conta.total_itens_centavos}
          descontoReais={descontoReais}
          onDescontoReais={setDescontoReais}
          motivoDesconto={motivoDesconto}
          onMotivoDesconto={setMotivoDesconto}
          formas={FORMAS_PAGAMENTO}
          atendimentoEmAndamento={["agendado", "presente", "em_atendimento"].includes(conta.agendamento_status ?? "")}
          busy={busy}
          onConfirmar={(p) => void concluir(p)}
          onFechar={() => {
            setDescontoReais(((conta.valor_desconto_centavos ?? 0) / 100).toFixed(2));
            setMotivoDesconto(conta.motivo_desconto ?? "");
            setReceber(false);
          }}
        />
      ) : null}

      <div className="cp-detalhe__col">
        <h5>Itens</h5>
        {itens.length === 0 ? (
          <p className="cp-detalhe__vazio">Nenhum item.</p>
        ) : (
          <ul>
            {itens.map((i) => (
              <li key={i.id}>
                <span>
                  {i.quantidade > 1 ? `${i.quantidade}× ` : ""}
                  {i.procedimento_nome ?? "—"}
                </span>
                <strong>{formatBRL(i.valor_centavos * i.quantidade)}</strong>
              </li>
            ))}
          </ul>
        )}
        {(conta.valor_desconto_centavos ?? 0) > 0 ? (
          <p className="cp-detalhe__obs">
            Desconto {formatBRL(conta.valor_desconto_centavos)}
            {conta.motivo_desconto ? ` — ${conta.motivo_desconto}` : ""}
          </p>
        ) : null}
      </div>

      <div className="cp-detalhe__col">
        <h5>Pagamentos</h5>
        {conta.pagamentos.length === 0 ? (
          <p className="cp-detalhe__vazio">Nenhum pagamento.</p>
        ) : (
          <ul>
            {conta.pagamentos.map((p) => (
              <li key={p.id}>
                <span>
                  {formatDataBr(p.registrado_em.slice(0, 10))} · {labelFormaPagamento(p.forma)}
                </span>
                <strong>{formatBRL(p.valor_centavos)}</strong>
              </li>
            ))}
          </ul>
        )}
        {conta.convenio_guia?.numero_guia ? (
          <p className="cp-detalhe__obs">Guia {conta.convenio_guia.numero_guia}</p>
        ) : null}
      </div>

      <div className="cp-detalhe__acoes">
        {aberta ? (
          <>
            <span className="cp-detalhe__saldo">
              A receber <strong>{formatBRL(valorReceber)}</strong>
            </span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || itens.length === 0}
              onClick={() => setReceber(true)}
            >
              <HandCoins className="h-4 w-4" /> Receber
            </button>
          </>
        ) : (
          <span className="cp-detalhe__saldo">{labelStatusCobranca(conta.status)}</span>
        )}
        <button
          type="button"
          // Conta paga: verde, igual aos outros botões de conta paga do sistema.
          className={conta.status === "pago" ? "btn btn-cobranca-paga btn-sm" : "btn btn-secondary btn-sm"}
          title="Tela completa da conta: incluir itens, faturar convênio, isentar, reabrir, estornar…"
          onClick={onAbrirCompleta}
        >
          <ExternalLink className="h-4 w-4" /> Ver conta
        </button>
      </div>
    </div>
  );
}

function ExtratoPaciente({
  pacienteId,
  voltar,
  contaInicial,
  onFechar,
  onMudou,
}: {
  pacienteId: number;
  voltar: string;
  /** Conta para já abrir (voltando da tela completa da conta). */
  contaInicial: number | null;
  onFechar: () => void;
  /** Recebeu algo: a lista da esquerda atualiza os saldos. */
  onMudou: () => void;
}) {
  const [ext, setExt] = useState<ExtratoPacienteFin | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aberta, setAberta] = useState<number | null>(contaInicial);
  const [verHistorico, setVerHistorico] = useState(false);
  const abrirCompleta = useAbrirContaCompleta(voltar);

  const carregar = useCallback(async () => {
    setErro(null);
    try {
      setExt(await financeiroPacientes.extrato(pacienteId));
    } catch (e) {
      setErro(e instanceof ApiError ? e.message : "Erro ao carregar o extrato");
    }
  }, [pacienteId]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const cmpContas = useMemo(
    () => ({
      data: (a: LinhaContaFin, b: LinhaContaFin) => cmpTexto(a.data, b.data),
      descricao: (a: LinhaContaFin, b: LinhaContaFin) => cmpTexto(a.descricao, b.descricao),
      total: (a: LinhaContaFin, b: LinhaContaFin) => cmpNum(a.liquido_centavos, b.liquido_centavos),
      saldo: (a: LinhaContaFin, b: LinhaContaFin) => cmpNum(a.saldo_centavos, b.saldo_centavos),
    }),
    [],
  );
  const contasSort = useTableSort(ext?.contas ?? [], cmpContas);

  if (erro) return <p className="fin-erro">{erro}</p>;
  if (!ext) return <p className="data-table__empty">Carregando…</p>;
  const t = ext.totais;

  return (
    <div className="cp-extrato">
      <div className="cp-extrato__topo">
        <div className="min-w-0">
          <h4 className="cp-extrato__nome">{ext.paciente.nome ?? "Paciente"}</h4>
          <p className="cp-extrato__sub">{ext.paciente.telefone ?? "Sem telefone"}</p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" title="Atualizar" onClick={() => void carregar()}>
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
        <button type="button" className="btn btn-secondary btn-sm" title="Fechar o extrato (Esc)" onClick={onFechar}>
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="cp-extrato__totais">
        <span>
          Total <strong>{formatBRL(t.total_centavos)}</strong>
        </span>
        <span>
          Pago <strong className="cp-ok">{formatBRL(t.pago_total_centavos)}</strong>
        </span>
        <span>
          Saldo <strong className="cp-saldo">{formatBRL(t.a_receber_centavos)}</strong>
        </span>
        {t.vencido_centavos ? (
          <span>
            Vencido <strong className="cp-vencido">{formatBRL(t.vencido_centavos)}</strong>
          </span>
        ) : null}
      </div>

      <div className="cp-extrato__lista scroll-interno">
        <table className="data-table cp-extrato__tabela">
          <thead>
            <tr>
              <th className="w-6" aria-label="Abrir" />
              <SortableTh col="data" label="Data" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
              <SortableTh col="descricao" label="Descrição" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
              <SortableTh col="total" label="Total" numeric className="dup-table__col-num" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
              <SortableTh col="saldo" label="Saldo" numeric className="dup-table__col-num" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
              <th>Situação</th>
            </tr>
          </thead>
          <tbody>
            {contasSort.sortedRows.length === 0 ? (
              <tr>
                <td colSpan={6} className="data-table__empty">Nenhuma conta.</td>
              </tr>
            ) : (
              contasSort.sortedRows.map((c) => {
                const ativa = aberta === c.id;
                return (
                  <Fragment key={c.id}>
                    <tr
                      className={`row-clickable${ativa ? " cp-linha--aberta" : ""}`}
                      title={ativa ? "Clique para fechar" : "Clique para ver itens e pagamentos"}
                      onClick={() => setAberta(ativa ? null : c.id)}
                    >
                      <td className="text-[var(--muted)]">
                        {ativa ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </td>
                      <td className="whitespace-nowrap">
                        {formatDataBr(c.data)}
                        {c.hora ? ` ${c.hora}` : ""}
                      </td>
                      <td>
                        {c.descricao}
                        <small className="cp-extrato__med">
                          {c.medico_nome ?? "—"} · {c.convenio_nome}
                        </small>
                      </td>
                      <td className="dup-table__col-num">{formatBRL(c.liquido_centavos)}</td>
                      <td className="dup-table__col-num">{c.saldo_centavos ? formatBRL(c.saldo_centavos) : "—"}</td>
                      <td>
                        <SituacaoFin c={c} />
                      </td>
                    </tr>
                    {ativa ? (
                      <tr className="cp-linha-detalhe">
                        <td colSpan={6}>
                          <DetalheContaInline
                            contaId={c.id}
                            onAbrirCompleta={() => abrirCompleta(c)}
                            onMudou={() => {
                              void carregar();
                              onMudou();
                            }}
                          />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>

        <button type="button" className="cp-historico__btn" onClick={() => setVerHistorico((v) => !v)}>
          {verHistorico ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          Pagamentos e histórico ({ext.movimentos.length})
        </button>
        {verHistorico ? (
          <table className="data-table">
            <thead>
              <tr>
                <th>Data</th>
                <th>Tipo</th>
                <th>Descrição</th>
                <th>Forma</th>
                <th className="dup-table__col-num">Valor</th>
              </tr>
            </thead>
            <tbody>
              {ext.movimentos.length === 0 ? (
                <tr>
                  <td colSpan={5} className="data-table__empty">Sem movimentos.</td>
                </tr>
              ) : (
                ext.movimentos.map((m, i) => (
                  <tr key={`${m.tipo}-${m.conta_id}-${i}`}>
                    <td>
                      {formatDataBr(m.data.slice(0, 10))}
                      {m.data.length > 10 ? ` ${m.data.slice(11, 16)}` : ""}
                    </td>
                    <td>{m.tipo === "pagamento" ? "Pagamento" : m.tipo === "estorno" ? "Estorno" : "Conta"}</td>
                    <td>{m.descricao}</td>
                    <td>{m.forma ? labelFormaPagamento(m.forma) : "—"}</td>
                    <td className="dup-table__col-num">
                      {m.tipo === "pagamento" ? "+ " : m.tipo === "estorno" ? "− " : ""}
                      {formatBRL(m.valor_centavos)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : null}
      </div>
    </div>
  );
}

export function ContasPacientesPage() {
  const [params, setParams] = useSearchParams();
  const loc = useLocation();
  const modo = (params.get("ver") === "contas" ? "contas" : "pacientes") as "pacientes" | "contas";
  const situacao = (params.get("situacao") as SituacaoFinanceiro | null) ?? "abertas";
  const de = params.get("de") ?? "";
  const ate = params.get("ate") ?? "";
  const busca = params.get("busca") ?? "";
  const pacienteAberto = Number(params.get("paciente")) || null;
  /** Conta já aberta no extrato (voltando da tela completa da conta). */
  const contaAberta = Number(params.get("conta")) || null;

  const [texto, setTexto] = useState(busca);
  const [pacientes, setPacientes] = useState<LinhaPacienteFin[]>([]);
  const [contas, setContas] = useState<LinhaContaFin[]>([]);
  const [totais, setTotais] = useState<TotaisFin | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);

  const {
    scrollRef: tableScrollRef,
    focusRowId,
    rowRef: focusRowRef,
    clearFocus: clearRowNavFocus,
    handleRowClick,
    handleRowKeyDown,
  } = useTableRowNavScroll<number>();

  const fecharExtrato = () => {
    const sp = new URLSearchParams(params);
    sp.delete("paciente");
    sp.delete("conta");
    setParams(sp, { replace: true });
  };

  useEffect(() => {
    if (!pacienteAberto) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") fecharExtrato();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pacienteAberto, params]);

  const mudar = (k: string, v: string) => {
    const sp = new URLSearchParams(params);
    if (v) sp.set(k, v);
    else sp.delete(k);
    if (k !== "paciente") sp.delete("paciente");
    sp.delete("conta");
    setParams(sp, { replace: true });
  };

  const filtro: FiltroFinanceiro = { busca, situacao, de, ate };
  const chave = JSON.stringify([modo, filtro]);
  const voltar = cobrancaReturnPath(loc.pathname, {
    ver: modo === "contas" ? "contas" : "",
    situacao: situacao === "abertas" ? "" : situacao,
    de,
    ate,
    busca,
    paciente: pacienteAberto ?? "",
  });

  const carregar = useCallback(async () => {
    setErro(null);
    setCarregando(true);
    try {
      if (modo === "contas") {
        const r = await financeiroPacientes.contas(filtro);
        setContas(r.contas);
        setTotais(r.totais);
      } else {
        const r = await financeiroPacientes.pacientes(filtro);
        setPacientes(r.pacientes);
        setTotais(r.totais);
      }
    } catch (e) {
      setErro(e instanceof ApiError ? e.message : "Erro ao carregar");
    } finally {
      setCarregando(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  useEffect(() => {
    setTexto(busca);
  }, [busca]);

  const cmpPac = useMemo(
    () => ({
      nome: (a: LinhaPacienteFin, b: LinhaPacienteFin) => cmpTexto(a.paciente_nome, b.paciente_nome),
      telefone: (a: LinhaPacienteFin, b: LinhaPacienteFin) => cmpTexto(a.paciente_telefone, b.paciente_telefone),
      contas: (a: LinhaPacienteFin, b: LinhaPacienteFin) => cmpNum(a.contas, b.contas),
      total: (a: LinhaPacienteFin, b: LinhaPacienteFin) => cmpNum(a.total_centavos, b.total_centavos),
      pago: (a: LinhaPacienteFin, b: LinhaPacienteFin) => cmpNum(a.pago_centavos, b.pago_centavos),
      saldo: (a: LinhaPacienteFin, b: LinhaPacienteFin) => cmpNum(a.saldo_centavos, b.saldo_centavos),
      atraso: (a: LinhaPacienteFin, b: LinhaPacienteFin) => cmpNum(a.atraso_centavos, b.atraso_centavos) || cmpNum(a.dias_atraso, b.dias_atraso),
    }),
    [],
  );
  const cmpContas = useMemo(
    () => ({
      data: (a: LinhaContaFin, b: LinhaContaFin) => cmpTexto(`${a.data} ${a.hora ?? ""}`, `${b.data} ${b.hora ?? ""}`),
      paciente: (a: LinhaContaFin, b: LinhaContaFin) => cmpTexto(a.paciente_nome, b.paciente_nome),
      convenio: (a: LinhaContaFin, b: LinhaContaFin) => cmpTexto(a.convenio_nome, b.convenio_nome),
      descricao: (a: LinhaContaFin, b: LinhaContaFin) => cmpTexto(a.descricao, b.descricao),
      medico: (a: LinhaContaFin, b: LinhaContaFin) => cmpTexto(a.medico_nome, b.medico_nome),
      total: (a: LinhaContaFin, b: LinhaContaFin) => cmpNum(a.liquido_centavos, b.liquido_centavos),
      pago: (a: LinhaContaFin, b: LinhaContaFin) => cmpNum(a.pago_centavos, b.pago_centavos),
      saldo: (a: LinhaContaFin, b: LinhaContaFin) => cmpNum(a.saldo_centavos, b.saldo_centavos),
    }),
    [],
  );
  const pacSort = useTableSort(pacientes, cmpPac);
  const contasSort = useTableSort(contas, cmpContas);

  const nomeAberto =
    pacientes.find((p) => p.paciente_id === pacienteAberto)?.paciente_nome ??
    contas.find((c) => c.paciente_id === pacienteAberto)?.paciente_nome;

  const abrirExtrato = (pacienteId: number, contaId?: number) => {
    const sp = new URLSearchParams(params);
    sp.set("paciente", String(pacienteId));
    if (contaId) sp.set("conta", String(contaId));
    else sp.delete("conta");
    setParams(sp, { replace: true });
  };

  return (
    <div className="page-stack contas-pac flex-1 min-h-0 overflow-hidden">
      <PageHeader
        title="Contas de pacientes"
        subtitle={
          pacienteAberto
            ? `Contas de pacientes › ${nomeAberto ?? "paciente"}`
            : "Quem deve, quanto e desde quando. Clique no paciente: o extrato abre ao lado."
        }
      />
      <div className="page-stack flex-1 min-h-0 overflow-hidden px-4 pb-4">
        {/* Lista sempre à esquerda; extrato do paciente ao lado (nada some da tela). */}
        <div className="cp-split cp-split--aberto">
        <div className="est-card est-card--page flex flex-col min-h-0 overflow-hidden flex-1 p-4">
            <div className="flex flex-col min-h-0 overflow-hidden flex-1 space-y-4">
              {totais ? (
                <div className="dup-resumo-grid">
                  <button type="button" className={`dup-resumo-card dup-resumo--aberto${situacao === "abertas" ? " dup-resumo-card--ativa" : ""}`} onClick={() => mudar("situacao", "")}>
                    <div className="dup-resumo-card__label">A receber</div>
                    <div className="dup-resumo-card__valor">{formatBRL(totais.a_receber_centavos)}</div>
                    <div className="dup-resumo-card__qtd">{totais.pacientes_devendo} paciente(s)</div>
                  </button>
                  <button type="button" className={`dup-resumo-card dup-resumo--vencida${situacao === "vencidas" ? " dup-resumo-card--ativa" : ""}`} onClick={() => mudar("situacao", "vencidas")}>
                    <div className="dup-resumo-card__label">Vencido</div>
                    <div className="dup-resumo-card__valor">{formatBRL(totais.vencido_centavos)}</div>
                  </button>
                  <div className="dup-resumo-card dup-resumo--paga dup-resumo-card--com-datas">
                    <div className="dup-resumo-card__label">Recebido {de || ate ? "no período" : "hoje"}</div>
                    <div className="dup-resumo-card__valor">{formatBRL(totais.recebido_centavos)}</div>
                  </div>
                  <button type="button" className={`dup-resumo-card dup-resumo--hoje${situacao === "convenio" ? " dup-resumo-card--ativa" : ""}`} onClick={() => mudar("situacao", "convenio")}>
                    <div className="dup-resumo-card__label">A faturar convênio</div>
                    <div className="dup-resumo-card__valor">{formatBRL(totais.a_faturar_centavos)}</div>
                  </button>
                </div>
              ) : null}

              <div className="toolbar cad-toolbar">
                <div className="toolbar-search">
                  <Search className="toolbar-search__icon" />
                  <input
                    value={texto}
                    onChange={(e) => setTexto(e.target.value.toUpperCase())}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        clearRowNavFocus();
                        mudar("busca", texto.trim());
                      }
                    }}
                    placeholder="Buscar nome, CPF ou telefone — Enter"
                    className="legacy-input"
                  />
                </div>
              </div>

              <div className="dup-painel-scroll scroll-interno scroll-interno--flex flex-1 min-h-0">
                <div className="dup-painel-interno">
                  <div className="dup-acoes-bar">
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void carregar()}>
                      <RefreshCw className={`h-3.5 w-3.5${carregando ? " animate-spin" : ""}`} />
                      Atualizar
                    </button>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => { clearRowNavFocus(); mudar("ver", ""); }}>
                      Por paciente
                    </button>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => { clearRowNavFocus(); mudar("ver", "contas"); }}>
                      Por conta
                    </button>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => mudar("situacao", "pagas")}>
                      Pagas
                    </button>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => mudar("situacao", "todas")}>
                      Todas
                    </button>
                    <label className="fin-periodo">
                      De
                      <DataIsoInput value={de} onValueChange={(v) => mudar("de", v)} allowEmpty />
                    </label>
                    <label className="fin-periodo">
                      até
                      <DataIsoInput value={ate} onValueChange={(v) => mudar("ate", v)} allowEmpty />
                    </label>
                    {busca || de || ate || situacao !== "abertas" ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          setTexto("");
                          clearRowNavFocus();
                          setParams(new URLSearchParams(modo === "contas" ? { ver: "contas" } : {}), { replace: true });
                        }}
                      >
                        Limpar
                      </button>
                    ) : null}
                    <span className="dup-acoes-bar__hint text-sm text-slate-600">{HINT}</span>
                  </div>

                  {erro ? <p className="fin-erro">{erro}</p> : null}

                  <div ref={tableScrollRef} className="dup-table-wrap dup-table-wrap--scroll-y panel panel-table">
                    {modo === "pacientes" ? (
                      <table className="data-table">
                        <thead>
                          <tr>
                            <SortableTh col="nome" label="Nome" sortCol={pacSort.sortCol} sortDir={pacSort.sortDir} onSort={pacSort.toggleSort} />
                            <SortableTh col="saldo" label="Saldo" numeric className="dup-table__col-num" sortCol={pacSort.sortCol} sortDir={pacSort.sortDir} onSort={pacSort.toggleSort} />
                            <SortableTh col="atraso" label="Atraso" numeric className="dup-table__col-num" sortCol={pacSort.sortCol} sortDir={pacSort.sortDir} onSort={pacSort.toggleSort} />
                          </tr>
                        </thead>
                        <tbody>
                          {carregando && pacSort.sortedRows.length === 0 ? (
                            <tr>
                              <td colSpan={3} className="data-table__empty">Carregando…</td>
                            </tr>
                          ) : null}
                          {!carregando && pacSort.sortedRows.length === 0 ? (
                            <tr>
                              <td colSpan={3} className="data-table__empty">Nenhum paciente neste filtro.</td>
                            </tr>
                          ) : null}
                          {pacSort.sortedRows.map((p) => {
                            const isNav = focusRowId === p.paciente_id;
                            return (
                              <tr
                                key={p.paciente_id}
                                ref={isNav ? focusRowRef : undefined}
                                tabIndex={isNav ? 0 : -1}
                                title="Clique para ver o extrato ao lado"
                                className={`row-clickable${isNav ? " row-nav-focus" : ""}${pacienteAberto === p.paciente_id ? " cp-linha--selecionada" : ""}`}
                                onClick={(ev) => {
                                  handleRowClick(p.paciente_id, ev, () => abrirExtrato(p.paciente_id));
                                  abrirExtrato(p.paciente_id);
                                }}
                                onKeyDown={(ev) =>
                                  handleRowKeyDown(
                                    ev,
                                    p.paciente_id,
                                    pacSort.sortedRows.map((r) => r.paciente_id),
                                    (id) => abrirExtrato(id),
                                  )
                                }
                              >
                                <td>{p.paciente_nome}</td>
                                <td className="dup-table__col-num">{p.saldo_centavos ? formatBRL(p.saldo_centavos) : "—"}</td>
                                <td className="dup-table__col-num">
                                  {p.atraso_centavos ? (
                                    <span className="dup-situacao dup-situacao--vencida">
                                      {formatBRL(p.atraso_centavos)} · {p.dias_atraso}d
                                    </span>
                                  ) : p.saldo_centavos ? (
                                    "Em dia"
                                  ) : (
                                    "—"
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    ) : (
                      <table className="data-table">
                        <thead>
                          <tr>
                            <SortableTh col="data" label="Data" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                            <SortableTh col="paciente" label="Paciente" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                            <SortableTh col="descricao" label="Descrição" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                            <SortableTh col="saldo" label="Saldo" numeric className="dup-table__col-num" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                            <th>Situação</th>
                          </tr>
                        </thead>
                        <tbody>
                          {carregando && contasSort.sortedRows.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="data-table__empty">Carregando…</td>
                            </tr>
                          ) : null}
                          {!carregando && contasSort.sortedRows.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="data-table__empty">Nenhuma conta neste filtro.</td>
                            </tr>
                          ) : null}
                          {contasSort.sortedRows.map((c) => {
                            const isNav = focusRowId === c.id;
                            return (
                              <tr
                                key={c.id}
                                ref={isNav ? focusRowRef : undefined}
                                tabIndex={isNav ? 0 : -1}
                                title="Clique para abrir esta conta no extrato ao lado"
                                className={`row-clickable${isNav ? " row-nav-focus" : ""}${contaAberta === c.id ? " cp-linha--selecionada" : ""}`}
                                onClick={(ev) => {
                                  handleRowClick(c.id, ev, () => abrirExtrato(c.paciente_id, c.id));
                                  abrirExtrato(c.paciente_id, c.id);
                                }}
                                onKeyDown={(ev) =>
                                  handleRowKeyDown(
                                    ev,
                                    c.id,
                                    contasSort.sortedRows.map((r) => r.id),
                                    () => abrirExtrato(c.paciente_id, c.id),
                                  )
                                }
                              >
                                <td>
                                  {formatDataBr(c.data)}
                                  {c.hora ? ` ${c.hora}` : ""}
                                </td>
                                <td>{c.paciente_nome}</td>
                                <td>{c.descricao}</td>
                                <td className="dup-table__col-num">{c.saldo_centavos ? formatBRL(c.saldo_centavos) : "—"}</td>
                                <td><SituacaoFin c={c} /></td>

                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>
              </div>
            </div>
        </div>
        <aside className="est-card cp-split__extrato" aria-label="Extrato do paciente">
          {pacienteAberto ? (
            <ExtratoPaciente
              key={pacienteAberto}
              pacienteId={pacienteAberto}
              voltar={voltar}
              contaInicial={contaAberta}
              onFechar={fecharExtrato}
              onMudou={() => void carregar()}
            />
          ) : (
            <div className="cp-vazio">
              <p className="cp-vazio__titulo">Escolha um paciente</p>
              <p className="cp-vazio__texto">
                Clique num nome da lista ao lado para ver o extrato, as contas e receber aqui mesmo.
              </p>
            </div>
          )}
        </aside>
        </div>
      </div>
    </div>
  );
}
