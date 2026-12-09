import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Printer, Trash2 } from "lucide-react";
import { AtendimentoCardTitulo } from "./AtendimentoCardTitulo";
import { CidAutocomplete } from "./CidAutocomplete";
import { DataIsoInput } from "./DataIsoInput";
import { FormActions } from "./FormActions";
import { ApiError, api, type AtestadoEmitido, type AtestadoNovo } from "../lib/api";
import { useAutoSalvar } from "../lib/useAutoSalvar";
import { useMessageBox } from "../lib/messageBoxContext";

/**
 * Atestado / Declaração — igual à Receita e ao Pedido: abas "Atestado 1, Declaração 2…",
 * "+ Novo atestado", lixeira, salva sozinho e "Imprimir" embaixo.
 * - Documento: atestado por DIAS, por HORÁRIO (das .. às ..) ou DECLARAÇÃO de comparecimento;
 * - Para: o PACIENTE ou o ACOMPANHANTE (nome e RG/CPF do acompanhante no documento).
 * Consulta finalizada: dá para fazer um NOVO (pedido depois; rodapé com a data de hoje), mas os
 * antigos ficam travados. O feito depois pode ser corrigido/excluído no mesmo dia por quem fez.
 */

type Tipo = AtestadoNovo["tipo"];
type Para = AtestadoNovo["para"];

const TIPOS: { id: Tipo; label: string }[] = [
  { id: "dias", label: "Atestado por dias" },
  { id: "horario", label: "Atestado por horário" },
  { id: "declaracao", label: "Declaração de comparecimento" },
];

/** Abas: o mesmo estilo das abas do sistema, só menores. */
const ABA = { minHeight: "2.25rem", padding: "0.35rem 1rem", fontSize: "0.95rem" } as const;

type Form = {
  tipo: Tipo;
  para: Para;
  acompanhante_nome: string;
  acompanhante_documento: string;
  data_referencia: string;
  hora_inicio: string;
  hora_fim: string;
  dias: number | "";
  cid_codigo: string;
  cid_descricao: string;
  texto_livre: string;
};

type Sugestao = { data: string; hora_inicio: string; hora_fim: string };

type Props = {
  prontuarioId: number;
  pacienteNome: string;
  /** Sem permissão de escrever: só vê e imprime. (Consulta finalizada NÃO impede fazer um novo.) */
  somenteLeitura?: boolean;
  onConsultaEncerrada?: () => void;
  onMudou?: () => void;
  cidInicial?: { codigo: string; descricao: string };
  onVoltar: () => void;
};

function dataBr(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

function hojeIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function snapshot(f: Form): string {
  return JSON.stringify(f);
}

function formVazio(s: Sugestao | null, cid?: { codigo: string; descricao: string }): Form {
  return {
    tipo: "dias",
    para: "paciente",
    acompanhante_nome: "",
    acompanhante_documento: "",
    data_referencia: s?.data ?? hojeIso(),
    hora_inicio: s?.hora_inicio ?? "",
    hora_fim: s?.hora_fim ?? "",
    dias: 1,
    cid_codigo: cid?.codigo ?? "",
    cid_descricao: cid?.descricao ?? "",
    texto_livre: "",
  };
}

function formDe(a: AtestadoEmitido, s: Sugestao | null): Form {
  return {
    tipo: (a.tipo as Tipo) || "dias",
    para: (a.para as Para) || "paciente",
    acompanhante_nome: a.acompanhante_nome ?? "",
    acompanhante_documento: a.acompanhante_documento ?? "",
    data_referencia: a.data_referencia ?? a.emitido_em?.slice(0, 10) ?? s?.data ?? hojeIso(),
    hora_inicio: a.hora_inicio ?? s?.hora_inicio ?? "",
    hora_fim: a.hora_fim ?? s?.hora_fim ?? "",
    dias: a.dias_afastamento ?? "",
    cid_codigo: a.cid_codigo ?? "",
    cid_descricao: a.cid_descricao ?? "",
    texto_livre: a.texto_livre ?? "",
  };
}

/** Pronto para gravar? (o salvamento automático só grava quando estiver completo) */
function problema(f: Form): string | null {
  if (f.para === "acompanhante" && !f.acompanhante_nome.trim()) return "Informe o nome do acompanhante.";
  if (!f.data_referencia) return "Informe a data.";
  if (f.tipo === "dias" && !(Number(f.dias) > 0)) return "Informe quantos dias de afastamento.";
  if (f.tipo !== "dias" && (!f.hora_inicio || !f.hora_fim)) return "Informe o horário (das … às …).";
  if (f.tipo !== "dias" && f.hora_fim < f.hora_inicio) return "O horário final não pode ser antes do inicial.";
  return null;
}

function corpo(f: Form): AtestadoNovo {
  return {
    tipo: f.tipo,
    para: f.para,
    acompanhante_nome: f.para === "acompanhante" ? f.acompanhante_nome.trim() : null,
    acompanhante_documento: f.para === "acompanhante" ? f.acompanhante_documento.trim() || null : null,
    data_referencia: f.data_referencia,
    hora_inicio: f.tipo === "dias" ? null : f.hora_inicio,
    hora_fim: f.tipo === "dias" ? null : f.hora_fim,
    dias_afastamento: f.tipo === "dias" ? Number(f.dias) : null,
    cid_codigo: f.cid_codigo || null,
    cid_descricao: f.cid_descricao || null,
    texto_livre: f.texto_livre.trim() || null,
  };
}

export function AtendimentoAtestadoPanel({
  prontuarioId,
  pacienteNome,
  somenteLeitura = false,
  onMudou,
  cidInicial,
  onVoltar,
}: Props) {
  const msg = useMessageBox();
  const [lista, setLista] = useState<AtestadoEmitido[]>([]);
  const [encerrada, setEncerrada] = useState(false);
  const [sugestao, setSugestao] = useState<Sugestao | null>(null);
  const [form, setForm] = useState<Form>(() => formVazio(null, cidInicial));
  const [baseline, setBaseline] = useState(() => snapshot(formVazio(null, cidInicial)));
  const [saving, setSaving] = useState(false);
  const [atestadoId, setAtestadoIdState] = useState<number | null>(null);
  const idRef = useRef<number | null>(null);
  const setAtestadoId = (id: number | null) => {
    idRef.current = id;
    setAtestadoIdState(id);
  };
  /** Um salvamento por vez: evita criar dois (automático + imprimir juntos). */
  const filaSalvar = useRef<Promise<unknown>>(Promise.resolve());

  const abrir = (a: AtestadoEmitido, s: Sugestao | null) => {
    const f = formDe(a, s);
    setForm(f);
    setBaseline(snapshot(f));
    setAtestadoId(a.id);
  };

  const comecarNovo = (s: Sugestao | null) => {
    const f = formVazio(s, cidInicial);
    setForm(f);
    setBaseline(snapshot(f));
    setAtestadoId(null);
  };

  useEffect(() => {
    let vivo = true;
    void (async () => {
      try {
        const r = await api.atestadosGet(prontuarioId);
        if (!vivo) return;
        setLista(r.atestados);
        setEncerrada(r.consulta_encerrada);
        setSugestao(r.sugestao);
        const ultimo = r.atestados[r.atestados.length - 1];
        if (ultimo) abrir(ultimo, r.sugestao);
        else comecarNovo(r.sugestao);
      } catch (e) {
        if (vivo) void msg.error(e instanceof ApiError ? e.message : "Erro ao carregar atestados");
      }
    })();
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prontuarioId, msg]);

  const atual = lista.find((a) => a.id === atestadoId) ?? null;
  /** Consulta aberta; ou novo; ou feito depois de finalizar, hoje (o servidor confere quem fez). */
  const editavel =
    !somenteLeitura &&
    (atestadoId == null ||
      !encerrada ||
      (atual?.apos_finalizar === 1 && atual.emitido_em.slice(0, 10) === hojeIso()));
  const travado = !editavel;
  const dirty = useMemo(() => snapshot(form) !== baseline, [form, baseline]);

  const salvar = (silencioso = false): Promise<boolean> => {
    const p = filaSalvar.current.then(() => salvarAgora(silencioso));
    filaSalvar.current = p.catch(() => undefined);
    return p;
  };

  const salvarAgora = async (silencioso = false): Promise<boolean> => {
    if (travado) return false;
    const erro = problema(form);
    if (erro) {
      if (!silencioso) void msg.warning(erro);
      return false;
    }
    if (!silencioso) setSaving(true);
    try {
      const id = idRef.current;
      const r = id == null
        ? await api.atestadoEmitir(prontuarioId, corpo(form))
        : await api.atestadoAtualizar(prontuarioId, id, corpo(form));
      setLista(r.atestados);
      setAtestadoId(r.id);
      setBaseline(snapshot(form));
      onMudou?.();
      return true;
    } catch (e) {
      if (!silencioso) void msg.error(e instanceof ApiError ? e.message : "Erro ao salvar");
      return false;
    } finally {
      setSaving(false);
    }
  };

  // Salva sozinho (1,5 s após digitar e ao sair), como a receita.
  const indicadorSalvo = useAutoSalvar({ chave: snapshot(form), dirty, desligado: travado, salvar });

  const imprimir = async () => {
    try {
      if (!travado && (dirty || idRef.current == null)) {
        if (!(await salvar())) return;
      }
      if (idRef.current == null) return;
      await api.atestadoImprimirUm(prontuarioId, idRef.current);
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao gerar PDF");
    }
  };

  const guardarAntesDeTrocar = async (): Promise<boolean> => {
    if (travado || !dirty || problema(form)) return true; // incompleto: descarta
    return salvar();
  };

  const novoAtestado = async () => {
    if (!(await guardarAntesDeTrocar())) return;
    comecarNovo(sugestao);
  };

  const abrirAtestado = async (id: number) => {
    if (id === idRef.current) return;
    if (!(await guardarAntesDeTrocar())) return;
    const a = lista.find((x) => x.id === id);
    if (a) abrir(a, sugestao);
  };

  const excluir = async () => {
    const id = idRef.current;
    if (id == null) return;
    const ok = await msg.confirm({
      title: "Excluir",
      message: "Excluir este atestado/declaração?",
      confirmLabel: "Excluir",
    });
    if (!ok) return;
    try {
      await filaSalvar.current;
      const r = await api.atestadoExcluir(prontuarioId, id);
      setLista(r.atestados);
      const ultimo = r.atestados[r.atestados.length - 1];
      if (ultimo) abrir(ultimo, sugestao);
      else comecarNovo(sugestao);
      onMudou?.();
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao excluir");
    }
  };

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  // ---- Prévia (o PDF usa o mesmo texto, montado no servidor) ----
  const comCid = form.tipo !== "declaracao" && form.para === "paciente";
  const nomeAcomp =
    (form.acompanhante_nome.trim() || "(nome do acompanhante)").toUpperCase() +
    (form.acompanhante_documento.trim() ? `, documento ${form.acompanhante_documento.trim()},` : "");
  const pac = pacienteNome.toUpperCase();
  const periodo = `das ${form.hora_inicio || "--:--"} às ${form.hora_fim || "--:--"}`;
  const dia = dataBr(form.data_referencia);
  const dias = form.dias || "_";
  const previa =
    form.tipo === "declaracao"
      ? form.para === "acompanhante"
        ? `Declaro, para os devidos fins, que ${nomeAcomp} esteve presente nesta clínica no dia ${dia}, no período ${periodo}, acompanhando o(a) paciente ${pac}, em atendimento médico.`
        : `Declaro, para os devidos fins, que ${pac} esteve presente nesta clínica no dia ${dia}, no período ${periodo}, para atendimento médico.`
      : form.tipo === "horario"
        ? form.para === "acompanhante"
          ? `Atesto, para os devidos fins, que ${nomeAcomp} esteve nesta clínica no dia ${dia}, no período ${periodo}, acompanhando o(a) paciente ${pac} em atendimento médico, devendo ser dispensado(a) de suas atividades nesse período.`
          : `Atesto, para os devidos fins, que o(a) paciente ${pac} esteve em atendimento médico no dia ${dia}, no período ${periodo}, devendo ser dispensado(a) de suas atividades nesse período.`
        : form.para === "acompanhante"
          ? `Atesto, para os devidos fins, que ${nomeAcomp} necessita de ${dias} dia(s) de afastamento de suas atividades, a partir de ${dia}, para acompanhar o(a) paciente ${pac} em tratamento médico.`
          : `Atesto para os devidos fins que o(a) paciente acima identificado(a) necessita de afastamento de suas atividades por ${dias} dia(s), a partir de ${dia}.`;
  const dataRodape = atual?.emitido_em ? dataBr(atual.emitido_em) : new Date().toLocaleDateString("pt-BR");

  const rotuloAba = (a: AtestadoEmitido, i: number) =>
    `${a.tipo === "declaracao" ? "Declaração" : "Atestado"} ${i + 1}`;

  return (
    <div className="prontuario-secao space-y-4">
      <AtendimentoCardTitulo titulo="Atestado / Declaração" pacienteNome={pacienteNome} />

      {encerrada && !somenteLeitura ? (
        <p className="doc-aviso">
          Consulta finalizada: os já feitos ficam só para imprimir. Use “Novo atestado” para um pedido feito
          depois — o texto cita o dia do atendimento e o rodapé sai com a data de hoje.
        </p>
      ) : null}

      {lista.length > 0 || atestadoId != null || !somenteLeitura ? (
        <nav className="cc-abas flex-wrap items-center" style={{ gap: "0.5rem" }} aria-label="Atestados deste atendimento">
          {lista.map((a, i) => (
            <button
              key={a.id}
              type="button"
              className={`cc-aba${a.id === atestadoId ? " cc-aba--ativa" : ""}`}
              style={ABA}
              title={a.apos_finalizar ? `Feito em ${dataBr(a.emitido_em)}` : undefined}
              onClick={() => void abrirAtestado(a.id)}
            >
              {rotuloAba(a, i)}
            </button>
          ))}
          {atestadoId == null && !somenteLeitura ? (
            <span className="cc-aba cc-aba--ativa" style={ABA}>
              {form.tipo === "declaracao" ? "Declaração" : "Atestado"} {lista.length + 1} (novo)
            </span>
          ) : null}
          {!somenteLeitura && atestadoId != null ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm ml-auto"
              title="Abre um em branco. O atual fica guardado e imprime sozinho."
              onClick={() => void novoAtestado()}
            >
              <Plus className="h-4 w-4" /> Novo atestado
            </button>
          ) : null}
          {editavel && atestadoId != null ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              title="Excluir este"
              aria-label="Excluir este atestado"
              onClick={() => void excluir()}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          ) : null}
        </nav>
      ) : null}

      <div className="atestado-panel__corpo">
        <fieldset
          className="declaracao-form content-start"
          style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
          disabled={travado}
        >
          <div className="declaracao-form__para">
            <span className="w-full text-sm font-medium">Documento</span>
            {TIPOS.map((t) => (
              <label key={t.id}>
                <input type="radio" name="at-tipo" checked={form.tipo === t.id} onChange={() => set("tipo", t.id)} />{" "}
                {t.label}
              </label>
            ))}
          </div>

          <div className="declaracao-form__para">
            <span className="w-full text-sm font-medium">Para</span>
            <label>
              <input type="radio" name="at-para" checked={form.para === "paciente"} onChange={() => set("para", "paciente")} />{" "}
              Paciente
            </label>
            <label>
              <input
                type="radio"
                name="at-para"
                checked={form.para === "acompanhante"}
                onChange={() => set("para", "acompanhante")}
              />{" "}
              Acompanhante
            </label>
          </div>

          {form.para === "acompanhante" ? (
            <div className="declaracao-form__linha">
              <label className="declaracao-form__campo declaracao-form__campo--largo">
                <span className="text-sm font-medium">Nome do acompanhante</span>
                <input
                  className="legacy-input w-full"
                  value={form.acompanhante_nome}
                  maxLength={150}
                  onChange={(e) => set("acompanhante_nome", e.target.value.toUpperCase())}
                />
              </label>
              <label className="declaracao-form__campo">
                <span className="text-sm font-medium">RG ou CPF (opcional)</span>
                <input
                  className="legacy-input w-full"
                  value={form.acompanhante_documento}
                  maxLength={40}
                  onChange={(e) => set("acompanhante_documento", e.target.value)}
                />
              </label>
            </div>
          ) : null}

          <div className="declaracao-form__linha">
            <label className="declaracao-form__campo">
              <span className="text-sm font-medium">{form.tipo === "dias" ? "A partir de" : "Dia"}</span>
              <DataIsoInput
                value={form.data_referencia}
                onValueChange={(v) => set("data_referencia", v)}
                className="legacy-input"
              />
            </label>
            {form.tipo === "dias" ? (
              <label className="declaracao-form__campo">
                <span className="text-sm font-medium">Dias de afastamento</span>
                <input
                  type="number"
                  min={1}
                  max={365}
                  className="legacy-input w-28"
                  value={form.dias}
                  onChange={(e) => set("dias", e.target.value ? Number(e.target.value) : "")}
                />
              </label>
            ) : (
              <>
                <label className="declaracao-form__campo">
                  <span className="text-sm font-medium">Das</span>
                  <input
                    type="time"
                    className="legacy-input"
                    value={form.hora_inicio}
                    onChange={(e) => set("hora_inicio", e.target.value)}
                  />
                </label>
                <label className="declaracao-form__campo">
                  <span className="text-sm font-medium">Às</span>
                  <input
                    type="time"
                    className="legacy-input"
                    value={form.hora_fim}
                    onChange={(e) => set("hora_fim", e.target.value)}
                  />
                </label>
              </>
            )}
          </div>

          {comCid ? (
            <CidAutocomplete
              codigo={form.cid_codigo}
              descricao={form.cid_descricao}
              disabled={travado}
              onChange={(codigo, descricao) => setForm((f) => ({ ...f, cid_codigo: codigo, cid_descricao: descricao }))}
            />
          ) : (
            <p className="text-sm text-[var(--muted)] m-0">
              Sem CID: {form.tipo === "declaracao" ? "declaração não leva diagnóstico." : "documento do acompanhante."}
            </p>
          )}

          <label className="declaracao-form__campo">
            <span className="text-sm font-medium">Texto complementar (opcional)</span>
            <textarea
              className="prontuario-secao__area atestado-panel__texto w-full"
              rows={3}
              value={form.texto_livre}
              maxLength={4000}
              onChange={(e) => set("texto_livre", e.target.value)}
            />
          </label>
        </fieldset>

        {/* Prévia ao lado, como vai sair impresso. */}
        <aside className="atestado-previa" aria-label="Prévia">
          <p className="atestado-previa__rotulo">Prévia — como vai sair impresso</p>
          <div className="atestado-previa__folha">
            <h4 className="atestado-previa__titulo">
              {form.tipo === "declaracao" ? "DECLARAÇÃO DE COMPARECIMENTO" : "ATESTADO MÉDICO"}
            </h4>
            <p className="atestado-previa__cab">
              Paciente: {pacienteNome}
              <br />
              Data: {dataRodape}
            </p>
            <hr />
            <p>{previa}</p>
            {comCid && (form.cid_codigo || form.cid_descricao) ? (
              <p>CID: {[form.cid_codigo, form.cid_descricao].filter(Boolean).join(" — ")}</p>
            ) : null}
            {form.texto_livre.trim() ? <p className="whitespace-pre-wrap">{form.texto_livre.trim()}</p> : null}
            <div className="atestado-previa__assinatura">
              _______________________________
              <br />
              Assinatura e carimbo do médico
            </div>
          </div>
        </aside>
      </div>

      <FormActions
        saving={saving}
        dirty={dirty}
        saved={atestadoId != null}
        saveLabel="Salvar"
        onSave={() => void salvar()}
        indicador={indicadorSalvo}
        onBack={onVoltar}
        backLabel="Voltar ao prontuário"
        somenteLeitura={travado}
      >
        <button type="button" className="btn btn-primary" onClick={() => void imprimir()}>
          <Printer className="h-4 w-4" /> Imprimir
        </button>
      </FormActions>
    </div>
  );
}
