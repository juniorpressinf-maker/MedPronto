/**
 * Busca de CEP (ViaCEP), silenciosa: sem internet, CEP inexistente ou demora → devolve null
 * e a tela simplesmente não preenche nada.
 */
export type EnderecoCep = {
  logradouro: string;
  bairro: string;
  cidade: string;
  uf: string;
};

export function soDigitosCep(v: string): string {
  return v.replace(/\D/g, "").slice(0, 8);
}

/** 12345678 → 12345-678 (enquanto digita também). */
export function formatarCep(v: string): string {
  const d = soDigitosCep(v);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}

export async function buscarCep(cep: string): Promise<EnderecoCep | null> {
  const d = soDigitosCep(cep);
  if (d.length !== 8) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const r = await fetch(`https://viacep.com.br/ws/${d}/json/`, { signal: ctrl.signal });
    if (!r.ok) return null;
    const j = (await r.json()) as {
      erro?: boolean | string;
      logradouro?: string;
      bairro?: string;
      localidade?: string;
      uf?: string;
    };
    if (j.erro) return null;
    return {
      logradouro: (j.logradouro ?? "").trim(),
      bairro: (j.bairro ?? "").trim(),
      cidade: (j.localidade ?? "").trim(),
      uf: (j.uf ?? "").trim(),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
