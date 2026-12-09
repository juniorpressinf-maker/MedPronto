import { useCallback, useEffect, useRef, useState } from "react";
import { isDataIsoValida } from "../lib/dataIso";

type Props = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "type" | "value" | "onChange"
> & {
  value: string;
  onValueChange: (iso: string) => void;
  /** Permite limpar o campo (filtros opcionais). */
  allowEmpty?: boolean;
};

/** Ano com 4 dígitos "de verdade": enquanto digita, o navegador passa por 0002, 0020, 0202… */
function anoCompleto(iso: string): boolean {
  const ano = Number(iso.slice(0, 4));
  return ano >= 1900 && ano <= 2100;
}

/**
 * Campo type="date". Pelo calendário, aplica na hora. Digitando, aplica assim que a data
 * estiver completa (dia, mês e ano com 4 dígitos) — não precisa sair do campo —, e nunca
 * busca com valor pela metade (ex.: ano 0202 enquanto digita 2026).
 */
export function DataIsoInput({
  value,
  onValueChange,
  allowEmpty = false,
  className = "legacy-input",
  disabled,
  onFocus,
  onKeyDown,
  onBlur,
  ...rest
}: Props) {
  const [picker, setPicker] = useState(value);
  const tecladoRef = useRef(false);

  useEffect(() => {
    setPicker(value);
  }, [value]);

  const aplicar = useCallback(
    (nova: string) => {
      if (!isDataIsoValida(nova) || nova === value) return;
      onValueChange(nova);
    },
    [value, onValueChange],
  );

  return (
    <input
      {...rest}
      type="date"
      className={className}
      disabled={disabled}
      value={picker}
      onFocus={(e) => {
        tecladoRef.current = false;
        onFocus?.(e);
      }}
      onKeyDown={(e) => {
        tecladoRef.current = true;
        if (e.key === "Enter") e.currentTarget.blur();
        onKeyDown?.(e);
      }}
      onChange={(e) => {
        const v = e.target.value;
        setPicker(v);
        if (!isDataIsoValida(v) || v === value) return;
        // Digitando: só quando o ano já tem 4 dígitos válidos (1900–2100).
        if (tecladoRef.current && !anoCompleto(v)) return;
        aplicar(v);
      }}
      onBlur={(e) => {
        tecladoRef.current = false;
        if (allowEmpty && picker === "" && value !== "") {
          onValueChange("");
        } else if (isDataIsoValida(picker) && anoCompleto(picker) && picker !== value) {
          aplicar(picker);
        } else {
          setPicker(value);
        }
        onBlur?.(e);
      }}
    />
  );
}
