import { RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { DataIsoInput } from "../../components/DataIsoInput";
import { PageHeader } from "../../components/PageHeader";
import { VoltarButton } from "../../components/VoltarButton";
import "../../financeiro.css";
import {
  ApiError,
  financeiroPacientes,
  type ExtratoPacienteFin,
  type FiltroFinanceiro,
  type LinhaContaFin,
  type LinhaPacienteFin,
  type SituacaoFinanceiro,
  type TotaisFin,
} from "../../lib/api";
import { cobrancaReturnPath, linkCobrancaConta } from "../../lib/cobrancaContaNav";
import { formatBRL, formatDataBr, labelFormaPagamento, labelStatusCobranca } from "../../lib/cobrancaFormat";
import { SortableTh, useTableSort } from "../../lib/useTableSort";
import { useTableRowNavScroll } from "../../lib/useTableRowNavScroll";

const HINT = "1 clique: ↑↓ navegar registros — ←→ rolar colunas — 2 cliques: extrato";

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

function BotaoReceber({ c, voltar }: { c: LinhaContaFin; voltar: string }) {
  const navigate = useNavigate();
  const receber = c.saldo_centavos > 0;
  return (
    <button
      type="button"
      className="btn btn-primary btn-sm"
      onClick={(e) => {
        e.stopPropagation();
        navigate(linkCobrancaConta(c.id, voltar, "Voltar às contas de pacientes"));
      }}
    >
      {receber ? "Receber" : "Ver"}
    </button>
  );
}

function ExtratoPaciente({
  pacienteId,
  voltar,
  onFechar,
}: {
  pacienteId: number;
  voltar: string;
  onFechar: () => void;
}) {
  const [ext, setExt] = useState<ExtratoPacienteFin | null>(null);
  const [erro, setErro] = useState<string | null>(null);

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
      convenio: (a: LinhaContaFin, b: LinhaContaFin) => cmpTexto(a.convenio_nome, b.convenio_nome),
      descricao: (a: LinhaContaFin, b: LinhaContaFin) => cmpTexto(a.descricao, b.descricao),
      medico: (a: LinhaContaFin, b: LinhaContaFin) => cmpTexto(a.medico_nome, b.medico_nome),
      total: (a: LinhaContaFin, b: LinhaContaFin) => cmpNum(a.liquido_centavos, b.liquido_centavos),
      pago: (a: LinhaContaFin, b: LinhaContaFin) => cmpNum(a.pago_centavos, b.pago_centavos),
      saldo: (a: LinhaContaFin, b: LinhaContaFin) => cmpNum(a.saldo_centavos, b.saldo_centavos),
    }),
    [],
  );
  const contasSort = useTableSort(ext?.contas ?? [], cmpContas);

  if (erro) return <p className="fin-erro">{erro}</p>;
  if (!ext) return <p className="data-table__empty">Carregando…</p>;
  const t = ext.totais;

  return (
    <div className="flex flex-col min-h-0 overflow-hidden flex-1 space-y-4">
      <div className="dup-painel-scroll scroll-interno scroll-interno--flex flex-1 min-h-0">
        <div className="dup-painel-interno">
          <div className="dup-acoes-bar">
            <VoltarButton onClick={onFechar}>Voltar</VoltarButton>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void carregar()}>
              <RefreshCw className="h-3.5 w-3.5" />
              Atualizar
            </button>
            <span className="dup-acoes-bar__hint text-sm text-slate-600">
              {ext.paciente.telefone ? `${ext.paciente.telefone} · ` : ""}
              Total {formatBRL(t.total_centavos)} · Pago {formatBRL(t.pago_total_centavos)} · Saldo{" "}
              {formatBRL(t.a_receber_centavos)}
              {t.vencido_centavos ? ` · Vencido ${formatBRL(t.vencido_centavos)}` : ""}
            </span>
          </div>
          <div className="dup-table-wrap dup-table-wrap--scroll-y panel panel-table">
            <table className="data-table">
              <thead>
                <tr>
                  <SortableTh col="data" label="Data" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                  <SortableTh col="convenio" label="Convênio" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                  <SortableTh col="descricao" label="Descrição" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                  <SortableTh col="medico" label="Médico" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                  <SortableTh col="total" label="Total" numeric className="dup-table__col-num" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                  <SortableTh col="pago" label="Pago" numeric className="dup-table__col-num" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                  <SortableTh col="saldo" label="Saldo" numeric className="dup-table__col-num" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                  <th>Situação</th>
                  <th className="data-table__actions">Ações</th>
                </tr>
              </thead>
              <tbody>
                {contasSort.sortedRows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="data-table__empty">Nenhuma conta.</td>
                  </tr>
                ) : (
                  contasSort.sortedRows.map((c) => (
                    <tr key={c.id}>
                      <td>
                        {formatDataBr(c.data)}
                        {c.hora ? ` ${c.hora}` : ""}
                      </td>
                      <td>{c.convenio_nome}</td>
                      <td>{c.descricao}</td>
                      <td>{c.medico_nome ?? "—"}</td>
                      <td className="dup-table__col-num">{formatBRL(c.liquido_centavos)}</td>
                      <td className="dup-table__col-num">{c.pago_centavos ? formatBRL(c.pago_centavos) : "—"}</td>
                      <td className="dup-table__col-num">{c.saldo_centavos ? formatBRL(c.saldo_centavos) : "—"}</td>
                      <td><SituacaoFin c={c} /></td>
                      <td className="data-table__actions">
                        <BotaoReceber c={c} voltar={voltar} />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            <p className="fin-selecao">Pagamentos e histórico</p>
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
          </div>
        </div>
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

  const abrirExtrato = (pacienteId: number) => mudar("paciente", String(pacienteId));

  return (
    <div className="page-stack contas-pac flex-1 min-h-0 overflow-hidden">
      <PageHeader
        title={pacienteAberto ? `Extrato — ${nomeAberto ?? "paciente"}` : "Contas de pacientes"}
        subtitle={pacienteAberto ? undefined : "Quem deve, quanto e desde quando. Receber abre a conta que já existe."}
      />
      <div className="page-stack flex-1 min-h-0 overflow-hidden px-4 pb-4">
        <div className="est-card est-card--page flex flex-col min-h-0 overflow-hidden flex-1 p-4">
          {pacienteAberto ? (
            <ExtratoPaciente key={pacienteAberto} pacienteId={pacienteAberto} voltar={voltar} onFechar={fecharExtrato} />
          ) : (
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
                            <SortableTh col="telefone" label="Telefone" sortCol={pacSort.sortCol} sortDir={pacSort.sortDir} onSort={pacSort.toggleSort} />
                            <SortableTh col="contas" label="Contas" numeric className="dup-table__col-num" sortCol={pacSort.sortCol} sortDir={pacSort.sortDir} onSort={pacSort.toggleSort} />
                            <SortableTh col="total" label="Total" numeric className="dup-table__col-num" sortCol={pacSort.sortCol} sortDir={pacSort.sortDir} onSort={pacSort.toggleSort} />
                            <SortableTh col="pago" label="Pago" numeric className="dup-table__col-num" sortCol={pacSort.sortCol} sortDir={pacSort.sortDir} onSort={pacSort.toggleSort} />
                            <SortableTh col="saldo" label="Saldo" numeric className="dup-table__col-num" sortCol={pacSort.sortCol} sortDir={pacSort.sortDir} onSort={pacSort.toggleSort} />
                            <SortableTh col="atraso" label="Atraso" numeric className="dup-table__col-num" sortCol={pacSort.sortCol} sortDir={pacSort.sortDir} onSort={pacSort.toggleSort} />
                            <th className="data-table__actions">Ações</th>
                          </tr>
                        </thead>
                        <tbody>
                          {carregando && pacSort.sortedRows.length === 0 ? (
                            <tr>
                              <td colSpan={8} className="data-table__empty">Carregando…</td>
                            </tr>
                          ) : null}
                          {!carregando && pacSort.sortedRows.length === 0 ? (
                            <tr>
                              <td colSpan={8} className="data-table__empty">Nenhum paciente neste filtro.</td>
                            </tr>
                          ) : null}
                          {pacSort.sortedRows.map((p) => {
                            const isNav = focusRowId === p.paciente_id;
                            return (
                              <tr
                                key={p.paciente_id}
                                ref={isNav ? focusRowRef : undefined}
                                tabIndex={isNav ? 0 : -1}
                                title="1 clique: ↑↓ navegar — 2 cliques: extrato"
                                className={`row-clickable${isNav ? " row-nav-focus" : ""}`}
                                onClick={(ev) => handleRowClick(p.paciente_id, ev, abrirExtrato)}
                                onKeyDown={(ev) =>
                                  handleRowKeyDown(
                                    ev,
                                    p.paciente_id,
                                    pacSort.sortedRows.map((r) => r.paciente_id),
                                    abrirExtrato,
                                  )
                                }
                              >
                                <td>{p.paciente_nome}</td>
                                <td>{p.paciente_telefone ?? "—"}</td>
                                <td className="dup-table__col-num">{p.contas}</td>
                                <td className="dup-table__col-num">{formatBRL(p.total_centavos)}</td>
                                <td className="dup-table__col-num">{p.pago_centavos ? formatBRL(p.pago_centavos) : "—"}</td>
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
                                <td className="data-table__actions">
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-sm"
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      abrirExtrato(p.paciente_id);
                                    }}
                                  >
                                    Extrato
                                  </button>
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
                            <SortableTh col="convenio" label="Convênio" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                            <SortableTh col="descricao" label="Descrição" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                            <SortableTh col="medico" label="Médico" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                            <SortableTh col="total" label="Total" numeric className="dup-table__col-num" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                            <SortableTh col="pago" label="Pago" numeric className="dup-table__col-num" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                            <SortableTh col="saldo" label="Saldo" numeric className="dup-table__col-num" sortCol={contasSort.sortCol} sortDir={contasSort.sortDir} onSort={contasSort.toggleSort} />
                            <th>Situação</th>
                            <th className="data-table__actions">Ações</th>
                          </tr>
                        </thead>
                        <tbody>
                          {carregando && contasSort.sortedRows.length === 0 ? (
                            <tr>
                              <td colSpan={10} className="data-table__empty">Carregando…</td>
                            </tr>
                          ) : null}
                          {!carregando && contasSort.sortedRows.length === 0 ? (
                            <tr>
                              <td colSpan={10} className="data-table__empty">Nenhuma conta neste filtro.</td>
                            </tr>
                          ) : null}
                          {contasSort.sortedRows.map((c) => {
                            const isNav = focusRowId === c.id;
                            return (
                              <tr
                                key={c.id}
                                ref={isNav ? focusRowRef : undefined}
                                tabIndex={isNav ? 0 : -1}
                                title="1 clique: ↑↓ navegar — 2 cliques: extrato"
                                className={`row-clickable${isNav ? " row-nav-focus" : ""}`}
                                onClick={(ev) => handleRowClick(c.id, ev, () => abrirExtrato(c.paciente_id))}
                                onKeyDown={(ev) =>
                                  handleRowKeyDown(
                                    ev,
                                    c.id,
                                    contasSort.sortedRows.map((r) => r.id),
                                    () => abrirExtrato(c.paciente_id),
                                  )
                                }
                              >
                                <td>
                                  {formatDataBr(c.data)}
                                  {c.hora ? ` ${c.hora}` : ""}
                                </td>
                                <td>{c.paciente_nome}</td>
                                <td>{c.convenio_nome}</td>
                                <td>{c.descricao}</td>
                                <td>{c.medico_nome ?? "—"}</td>
                                <td className="dup-table__col-num">{formatBRL(c.liquido_centavos)}</td>
                                <td className="dup-table__col-num">{c.pago_centavos ? formatBRL(c.pago_centavos) : "—"}</td>
                                <td className="dup-table__col-num">{c.saldo_centavos ? formatBRL(c.saldo_centavos) : "—"}</td>
                                <td><SituacaoFin c={c} /></td>
                                <td className="data-table__actions">
                                  <BotaoReceber c={c} voltar={voltar} />
                                </td>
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
          )}
        </div>
      </div>
    </div>
  );
}
