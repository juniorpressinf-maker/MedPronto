import { Fragment, useEffect, useMemo, useRef, useState } from "react";

import { DocAcoes } from "./DocAcoes";
import { NomeAutocomplete } from "./NomeAutocomplete";

import { Plus, Trash2 } from "lucide-react";
import {
  ApiError,
  api,
  type ReceitaItem,
  type ReceitaResposta,
  type ReceitaResumo,
  type VariacaoPrescricao,
} from "../lib/api";

import { snapshotForm } from "../lib/formDirty";
import { upperPrompt } from "../lib/upperPrompt";
import { sugerirVia } from "../lib/classificacaoDocs";
import { focarCampoInicial } from "../lib/focoInicial";
import { useAutoSalvar } from "../lib/useAutoSalvar";
import { useMessageBox } from "../lib/messageBoxContext";



const ITEM_VAZIO = (): ReceitaItem => ({

  medicamento: "",

  dosagem: "",

  via: "",

  posologia: "",

  quantidade: "",

  duracao_dias: null,

});



/** Linha sem nada digitado (a do fim, sempre presente para digitar). */
const linhaVazia = (i: ReceitaItem) =>
  !i.medicamento.trim() && !i.dosagem && !i.via && !i.posologia && !i.quantidade && i.duracao_dias == null;

/** Sugestões do campo Via (igual ao Clinicar). */
/** Abas das receitas do atendimento: o mesmo estilo das abas do sistema, só menores. */
const ABA_RECEITA = { minHeight: "2.25rem", padding: "0.35rem 1rem", fontSize: "0.95rem" } as const;

const VIAS = ["ORAL", "SUBLINGUAL", "TÓPICA", "INALATÓRIA", "NASAL", "OFTÁLMICA", "OTOLÓGICA", "RETAL", "VAGINAL", "INTRAMUSCULAR", "SUBCUTÂNEA", "ENDOVENOSA"];

function snapshotReceita(observacoes: string, itens: ReceitaItem[]) {

  return snapshotForm({

    observacoes,

    itens: itens.filter((i) => !linhaVazia(i)).map((i) => ({

      medicamento: i.medicamento,

      dosagem: i.dosagem ?? "",

      via: i.via ?? "",

      posologia: i.posologia ?? "",

      quantidade: i.quantidade ?? "",

      duracao_dias: i.duracao_dias ?? null,

    })),

  });

}



/** Igual ao backend (catalogoNomes.normalizarNomeCatalogo). */
function normalizar(v: string | null | undefined): string {
  return (v ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Igual ao backend: identifica a forma de prescrever (para ocultar/deduplicar). */
function assinaturaVariacao(v: Pick<ReceitaItem, "dosagem" | "via" | "posologia" | "quantidade" | "duracao_dias">): string {
  return [v.dosagem, v.via, v.posologia, v.quantidade, v.duracao_dias == null ? "" : String(v.duracao_dias)]
    .map(normalizar)
    .join("|");
}

/** "1 CP · ORAL · 6/6H · 20 CP · 5 dias" */
function resumoVariacao(v: VariacaoPrescricao): string {
  return [v.dosagem, v.via, v.posologia, v.quantidade, v.duracao_dias ? `${v.duracao_dias} dias` : null]
    .filter((x) => x != null && String(x).trim())
    .join(" · ");
}

type Props = {

  prontuarioId: number;

  pacienteNome: string;

  somenteLeitura?: boolean;

  onConsultaEncerrada?: () => void;

  /** Salvou: o atendimento atualiza a marcação do botão "Receita". */
  onMudou?: () => void;

  onVoltar: () => void;

};



export function AtendimentoReceitaPanel({ prontuarioId, pacienteNome, somenteLeitura = false, onConsultaEncerrada, onMudou, onVoltar }: Props) {

  const msg = useMessageBox();

  const [observacoes, setObservacoes] = useState("");

  const [itens, setItens] = useState<ReceitaItem[]>([ITEM_VAZIO()]);

  const [baseline, setBaseline] = useState("");
  /** Memória de prescrição por linha (aparece ao escolher o medicamento na lista). */
  const [memoria, setMemoria] = useState<Record<number, { nome: string; variacoes: VariacaoPrescricao[] }>>({});
  const [saving, setSaving] = useState(false);
  const [, setSaved] = useState(false);
  const painelRef = useRef<HTMLDivElement>(null);
  /**
   * Receita da tela. O atendimento pode ter várias ("Nova receita" depois de imprimir):
   * cada uma imprime só os seus medicamentos. null = receita nova ainda não gravada.
   */
  const [receitaId, setReceitaIdState] = useState<number | null>(null);
  const receitaIdRef = useRef<number | null>(null);
  const setReceitaId = (id: number | null) => {
    receitaIdRef.current = id;
    setReceitaIdState(id);
  };
  const [receitas, setReceitas] = useState<ReceitaResumo[]>([]);
  /** Um salvamento por vez: evita criar duas receitas novas (automático + imprimir juntos). */
  const filaSalvar = useRef<Promise<unknown>>(Promise.resolve());
  /**
   * Igual ao pedido de exames: a linha nova só abre quando o medicamento da última
   * linha fica pronto (escolhido na lista ou ao sair do campo) — não a cada letra.
   */
  const garantirLinhaNova = () => {
    if (somenteLeitura) return;
    setItens((prev) => (prev[prev.length - 1]?.medicamento.trim() ? [...prev, ITEM_VAZIO()] : prev));
  };
  /** Linhas carregadas + uma em branco no fim para o próximo medicamento. */
  const comLinhaFinal = (rows: ReceitaItem[]) =>
    rows.length ? (somenteLeitura ? rows : [...rows, ITEM_VAZIO()]) : [ITEM_VAZIO()];

  /** Põe na tela a receita que veio do servidor. */
  const mostrarReceita = (r: ReceitaResposta) => {
    const obs = r.receita?.observacoes ?? "";
    const rows = comLinhaFinal(r.itens);
    setObservacoes(obs);
    setItens(rows);
    setBaseline(snapshotReceita(obs, rows));
    setSaved(Boolean(r.receita?.id));
    setReceitaId(r.receita?.id ?? null);
    setReceitas(r.receitas ?? []);
    setMemoria({});
  };

  useEffect(() => {
    let active = true;
    const vazio = [ITEM_VAZIO()];
    setObservacoes("");
    setItens(vazio);
    setBaseline(snapshotReceita("", vazio));
    setSaved(false);
    setReceitaId(null);
    setReceitas([]);

    void (async () => {
      try {
        const r = await api.receitaGet(prontuarioId);
        if (!active) return;
        mostrarReceita(r);
        focarCampoInicial(painelRef.current);
      } catch (e) {
        if (!active) return;
        void msg.error(e instanceof ApiError ? e.message : "Erro ao carregar receita");
      }
    })();

    return () => {
      active = false;
    };
  }, [prontuarioId, msg]);



  const dirty = useMemo(

    () => snapshotReceita(observacoes, itens) !== baseline,

    [observacoes, itens, baseline],

  );



  const salvar = (silencioso = false): Promise<boolean> => {
    const p = filaSalvar.current.then(() => salvarAgora(silencioso));
    filaSalvar.current = p.catch(() => undefined);
    return p;
  };

  const salvarAgora = async (silencioso = false): Promise<boolean> => {

    const validos = itens.filter((i) => i.medicamento.trim());

    if (!validos.length) {

      if (!silencioso) void msg.warning("Informe ao menos um medicamento");

      return false;

    }

    if (!silencioso) setSaving(true);

    try {

      const idAtual = receitaIdRef.current;
      const r = await api.receitaSave(prontuarioId, {
        observacoes,
        itens: validos,
        receita_id: idAtual,
        nova: idAtual == null,
      });
      // Receita nova: daqui em diante grava sempre nela (não cria outra a cada salvamento).
      setReceitaId(r.receita?.id ?? null);
      setReceitas(r.receitas ?? []);
      if (silencioso) {
        // Automático: não recarrega (não mexe no que o médico está digitando).
        setBaseline(snapshotReceita(observacoes, itens));
        setSaved(true);
        onMudou?.();
        return true;
      }

      onMudou?.();
      mostrarReceita(r);
      return true;

    } catch (e) {

      if (e instanceof ApiError && e.status === 409) {
        if (!silencioso) void msg.warning(e.message);
        onConsultaEncerrada?.();
        return false;
      }

      if (!silencioso) void msg.error(e instanceof ApiError ? e.message : "Erro ao salvar");

    } finally {

      setSaving(false);

    }

    return false;
  };

  // Salva sozinho (1,5 s após digitar e ao sair); o botão Salvar vira indicador.
  const indicadorSalvo = useAutoSalvar({
    chave: JSON.stringify(snapshotReceita(observacoes, itens)),
    dirty,
    desligado: somenteLeitura,
    salvar,
  });

  const imprimir = async () => {
    try {
      // Com alteração não salva: salva antes (o PDF sai do que está gravado).
      // Abre direto a janela da impressora (igual ao Clinicar). Só ESTA receita.
      if (dirty || receitaIdRef.current == null) {
        if (!(await salvar())) return;
      }
      await api.receitaImprimir(prontuarioId, receitaIdRef.current);
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao gerar PDF");
    }
  };

  /** Grava o que está na tela (se tiver algo) antes de trocar de receita. */
  const guardarAntesDeTrocar = async (): Promise<boolean> => {
    if (!dirty) return true;
    if (!itens.some((i) => i.medicamento.trim())) return true; // nada para guardar
    return salvar();
  };

  /** "Nova receita": folha em branco; a anterior fica guardada e sai sozinha. */
  const novaReceita = async () => {
    if (!(await guardarAntesDeTrocar())) return;
    const vazio = [ITEM_VAZIO()];
    setObservacoes("");
    setItens(vazio);
    setBaseline(snapshotReceita("", vazio));
    setSaved(false);
    setReceitaId(null);
    setMemoria({});
    focarCampoInicial(painelRef.current);
  };

  /** Excluir a receita aberta (só com a consulta aberta; o servidor confere). */
  const excluirReceita = async () => {
    const id = receitaIdRef.current;
    if (id == null) return;
    const ok = await msg.confirm({
      title: "Excluir receita",
      message: "Excluir esta receita e todos os medicamentos dela?",
      confirmLabel: "Excluir",
    });
    if (!ok) return;
    try {
      await filaSalvar.current; // espera salvamento automático pendente
      mostrarReceita(await api.receitaExcluir(prontuarioId, id));
      onMudou?.();
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao excluir a receita");
    }
  };

  const abrirReceita = async (id: number) => {
    if (id === receitaIdRef.current) return;
    if (!(await guardarAntesDeTrocar())) return;
    try {
      mostrarReceita(await api.receitaGet(prontuarioId, id));
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao abrir a receita");
    }
  };



  const setItem = (idx: number, patch: Partial<ReceitaItem>) => {
    const upperPatch = { ...patch };
    for (const key of [
      "medicamento",
      "dosagem",
      "via",
      "posologia",
      "quantidade",
    ] as const) {
      if (typeof upperPatch[key] === "string") {
        upperPatch[key] = upperPrompt(upperPatch[key]!);
      }
    }
    setItens((prev) =>
      prev.map((row, i) => (i === idx ? { ...row, ...upperPatch } : row)),
    );
  };



  /** Preenche dose/via/posologia/qtd/dias com a forma lembrada (só campos vazios, salvo `forcar`). */
  const aplicarVariacao = (idx: number, v: VariacaoPrescricao, forcar: boolean, nome?: string) => {
    setItens((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        // Resposta chegou depois de excluir/trocar a linha: não preenche remédio errado.
        if (nome != null && normalizar(row.medicamento) !== normalizar(nome)) return row;
        const vazio = (x: unknown) => x == null || x === "";
        const pega = <T,>(atual: T, novo: T) => (forcar || vazio(atual) ? novo ?? atual : atual);
        return {
          ...row,
          dosagem: pega(row.dosagem, v.dosagem ?? ""),
          via: pega(row.via, v.via ?? ""),
          posologia: pega(row.posologia, v.posologia ?? ""),
          quantidade: pega(row.quantidade, v.quantidade ?? ""),
          duracao_dias: pega(row.duracao_dias, v.duracao_dias),
        };
      }),
    );
  };

  /**
   * Via vazia: sugere pelo nome/dose/posologia (POMADA → TÓPICA, GOTAS NO OUVIDO → OTOLÓGICA...).
   * A receita sai agrupada por uso (USO ORAL, USO TÓPICO...) conforme este campo.
   */
  const completarVia = (idx: number) => {
    setItens((prev) =>
      prev.map((row, i) => {
        if (i !== idx || (row.via ?? "").trim() || !row.medicamento.trim()) return row;
        const via = sugerirVia(row.medicamento, row.dosagem, row.posologia);
        return via ? { ...row, via } : row;
      }),
    );
  };

  /** Escolheu o medicamento na lista: grava o nome e busca a memória do médico. */
  const escolherMedicamento = async (idx: number, nome: string) => {
    setItem(idx, { medicamento: nome });
    garantirLinhaNova();
    await buscarMemoria(idx, upperPrompt(nome));
  };

  /** Saiu do campo após digitar o nome (sem clicar na lista): busca a memória se a linha está vazia. */
  const sairMedicamento = (idx: number, row: ReceitaItem, valor: string) => {
    const nome = valor.trim();
    if (nome) garantirLinhaNova();
    if (nome) completarVia(idx);
    if (nome.length < 2 || memoria[idx]?.nome === nome) return;
    const vazia = !row.dosagem && !row.via && !row.posologia && !row.quantidade && row.duracao_dias == null;
    if (vazia) void buscarMemoria(idx, nome);
  };

  const buscarMemoria = async (idx: number, nome: string) => {
    setMemoria((m) => ({ ...m, [idx]: { nome, variacoes: [] } }));
    let doServidor: VariacaoPrescricao[] = [];
    let ocultas = new Set(ocultasTela.current.get(normalizar(nome)) ?? []);
    try {
      const r = await api.receitaMemoria(prontuarioId, nome);
      doServidor = r.variacoes;
      ocultas = new Set([...ocultas, ...r.ocultas]);
    } catch {
      /* sem memória do servidor: usa só as linhas da tela */
    }
    // Mesmo remédio em outra linha DESTA receita (ainda que não salva): vale primeiro.
    // O que o médico excluiu (×) não volta, nem vindo das linhas da tela.
    const locais: VariacaoPrescricao[] = itens
      .filter((r, i) => i !== idx && normalizar(r.medicamento) === normalizar(nome))
      .map((r) => ({
        assinatura: assinaturaVariacao(r),
        dosagem: r.dosagem ?? null,
        via: r.via ?? null,
        posologia: r.posologia ?? null,
        quantidade: r.quantidade ?? null,
        duracao_dias: r.duracao_dias ?? null,
        usos: 1,
      }))
      .filter((v) => v.assinatura.replace(/\|/g, "") && !ocultas.has(v.assinatura));
    const vistas = new Set(locais.map((v) => v.assinatura));
    const todas = [
      ...locais.filter((v, i) => locais.findIndex((x) => x.assinatura === v.assinatura) === i),
      ...doServidor.filter((v) => !vistas.has(v.assinatura) && !ocultas.has(v.assinatura)),
    ].slice(0, 3);
    setMemoria((m) => (m[idx]?.nome === nome ? { ...m, [idx]: { nome, variacoes: todas } } : m));
    if (todas[0]) aplicarVariacao(idx, todas[0], false, nome);
    // Memória sem via (ou remédio novo): sugere pelo texto.
    completarVia(idx);
  };

  /** Variações excluídas (×) nesta tela, por medicamento — vale até o servidor responder. */
  const ocultasTela = useRef(new Map<string, Set<string>>());

  const ocultarVariacao = async (idx: number, v: VariacaoPrescricao) => {
    const mem = memoria[idx];
    if (!mem) return;
    try {
      await api.receitaMemoriaOcultar(prontuarioId, mem.nome, v.assinatura);
      const chave = normalizar(mem.nome);
      const set = ocultasTela.current.get(chave) ?? new Set<string>();
      set.add(v.assinatura);
      ocultasTela.current.set(chave, set);
      setMemoria((m) =>
        m[idx]
          ? { ...m, [idx]: { ...m[idx], variacoes: m[idx].variacoes.filter((x) => x.assinatura !== v.assinatura) } }
          : m,
      );
      // Se a linha está preenchida justamente com a forma excluída, limpa (senão ela é salva de novo).
      setItens((prev) =>
        prev.map((row, i) =>
          i === idx && normalizar(row.medicamento) === chave && assinaturaVariacao(row) === v.assinatura
            ? { ...row, dosagem: "", via: "", posologia: "", quantidade: "", duracao_dias: null }
            : row,
        ),
      );
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao ocultar sugestão");
    }
  };

  return (
    <div className="doc-painel receita receita-panel" ref={painelRef}>
      <header className="doc-painel__topo">
        <h2>Receituário</h2>
        <span>{pacienteNome}</span>
      </header>
      {somenteLeitura ? <p className="doc-aviso">Consulta finalizada: receita só para leitura e impressão.</p> : null}
      {receitas.length > 1 || (receitas.length === 1 && receitaId == null) || (!somenteLeitura && receitaId != null) ? (
        <nav className="cc-abas receita__abas flex-wrap items-center"
          style={{ gap: "0.5rem", marginBottom: "0.5rem" }} aria-label="Receitas deste atendimento">
          {receitas.map((r, i) => (
            <button
              key={r.id}
              type="button"
              className={`cc-aba${r.id === receitaId ? " cc-aba--ativa" : ""}`}
              style={ABA_RECEITA}
              title={r.resumo ?? ""}
              onClick={() => void abrirReceita(r.id)}
            >
              Receita {i + 1}
              <small> ({r.total_itens})</small>
            </button>
          ))}
          {receitaId == null && receitas.length > 0 ? (
            <span className="cc-aba cc-aba--ativa" style={ABA_RECEITA}>Receita {receitas.length + 1} (nova)</span>
          ) : null}
          {!somenteLeitura && receitaId != null ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm ml-auto"
              title="Abre uma receita em branco. A atual fica guardada e imprime sozinha."
              onClick={() => void novaReceita()}
            >
              <Plus className="h-4 w-4" /> Nova receita
            </button>
          ) : null}
          {!somenteLeitura && receitaId != null ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              title="Excluir esta receita"
              aria-label="Excluir esta receita"
              onClick={() => void excluirReceita()}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          ) : null}
        </nav>
      ) : null}
      <datalist id={`receita-vias-${prontuarioId}`}>
        {VIAS.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
      <div className="dup-table-wrap receita__tabela receita-panel__tabela">
        <table className="data-table receita__table">
          <thead>
            <tr>
              <th className="th-sem-ord">Medicamento</th>
              <th className="th-sem-ord">Dose</th>
              <th className="th-sem-ord">Via</th>
              <th className="th-sem-ord">Posologia</th>
              <th className="th-sem-ord">Qtd</th>
              <th className="th-sem-ord">Dias</th>
              {!somenteLeitura ? <th className="th-sem-ord" /> : null}
            </tr>
          </thead>
          <tbody>
            {itens.map((row, idx) => (
              <Fragment key={idx}>
                <tr>
                  <td className="receita__col-medicamento">
                    <NomeAutocomplete
                      value={row.medicamento}
                      readOnly={somenteLeitura}
                      placeholder="Digite o medicamento"
                      buscar={(q) => api.receitaSugestoes(prontuarioId, q).then((r) => r.itens)}
                      onChange={(v) => setItem(idx, { medicamento: v })}
                      onSelecionar={(nome) => void escolherMedicamento(idx, nome)}
                      onSair={(v) => sairMedicamento(idx, row, v)}
                      focoInicial={idx === 0}
                    />
                  </td>
                  <td>
                    <input
                      className="legacy-input w-full"
                      value={row.dosagem ?? ""}
                      readOnly={somenteLeitura}
                      placeholder="1 CP"
                      onChange={(e) => setItem(idx, { dosagem: e.target.value })}
                      onBlur={() => completarVia(idx)}
                    />
                  </td>
                  <td>
                    <input
                      className="legacy-input w-full"
                      list={`receita-vias-${prontuarioId}`}
                      value={row.via ?? ""}
                      title="Define o grupo na receita impressa (USO ORAL, USO TÓPICO...). Vazio: o sistema sugere."
                      readOnly={somenteLeitura}
                      onChange={(e) => setItem(idx, { via: e.target.value })}
                    />
                  </td>
                  <td className="receita__col-posologia">
                    <input
                      className="legacy-input w-full"
                      value={row.posologia ?? ""}
                      readOnly={somenteLeitura}
                      placeholder="DE 8/8 HORAS"
                      onChange={(e) => setItem(idx, { posologia: e.target.value })}
                      onBlur={() => completarVia(idx)}
                    />
                  </td>
                  <td>
                    <input
                      className="legacy-input w-full"
                      value={row.quantidade ?? ""}
                      readOnly={somenteLeitura}
                      placeholder="1 CX"
                      onChange={(e) => setItem(idx, { quantidade: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      type="number"
                      min={1}
                      className="legacy-input w-full min-w-0"
                      value={row.duracao_dias ?? ""}
                      readOnly={somenteLeitura}
                      onChange={(e) => setItem(idx, { duracao_dias: e.target.value ? Number(e.target.value) : null })}
                    />
                  </td>
                  {!somenteLeitura ? (
                    <td>
                      {idx === itens.length - 1 && linhaVazia(row) ? null : (
                        <button
                          type="button"
                          className="btn btn-sm"
                          title="Remover"
                          onClick={() => {
                            setItens((prev) => prev.filter((_, i) => i !== idx));
                            setMemoria({});
                          }}
                        >
                          ×
                        </button>
                      )}
                    </td>
                  ) : null}
                </tr>
                {!somenteLeitura && memoria[idx]?.variacoes.length ? (
                  <tr className="receita__memoria">
                    <td colSpan={7}>
                      <span className="receita__memoria-titulo">Como você costuma receitar:</span>
                      {memoria[idx].variacoes.map((v) => (
                        <span key={v.assinatura} className="receita__memoria-chip">
                          <button type="button" title="Usar esta forma" onClick={() => aplicarVariacao(idx, v, true)}>
                            {resumoVariacao(v)}
                            {v.usos > 1 ? <small> ({v.usos}×)</small> : null}
                          </button>
                          <button
                            type="button"
                            className="receita__memoria-ocultar"
                            title="Não sugerir mais esta forma"
                            onClick={() => void ocultarVariacao(idx, v)}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <label className="doc-rotulo" htmlFor={`receita-obs-${prontuarioId}`}>
        Observações da receita <small>(saem no fim da receita impressa)</small>
      </label>
      <textarea
        id={`receita-obs-${prontuarioId}`}
        className="doc-area"
        rows={3}
        placeholder="Ex.: tomar após as refeições; retornar em 15 dias…"
        value={observacoes}
        readOnly={somenteLeitura}
        onChange={(e) => setObservacoes(upperPrompt(e.target.value))}
      />
      <DocAcoes indicador={indicadorSalvo} saving={saving} onVoltar={onVoltar} onImprimir={() => void imprimir()} />
    </div>
  );
}
