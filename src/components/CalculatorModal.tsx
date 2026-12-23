import { useState } from "react";
import { Delete, X } from "lucide-react";

interface CalculatorModalProps {
  onClose: () => void;
}

const BUTTONS = [
  "C", "(", ")", "÷",
  "7", "8", "9", "×",
  "4", "5", "6", "−",
  "1", "2", "3", "+",
  "0", ".", "back", "=",
];

function evaluateExpression(raw: string): string {
  const cleaned = raw
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/−/g, "-")
    .replace(/\s+/g, "");
  if (!cleaned || !/^[0-9+\-*/().]+$/.test(cleaned)) {
    return "Error";
  }
  try {
    // Safe shunting-yard parser (no eval or Function)
    const tokens: string[] = [];
    let num = "";
    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (/[0-9.]/.test(ch)) {
        num += ch;
      } else {
        if (num) {
          tokens.push(num);
          num = "";
        }
        if (ch === "-" && (tokens.length === 0 || ["+", "-", "*", "/", "("].includes(tokens[tokens.length - 1]))) {
          num = "-";
        } else {
          tokens.push(ch);
        }
      }
    }
    if (num) tokens.push(num);

    const output: string[] = [];
    const ops: string[] = [];
    const prec: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2 };

    for (const tok of tokens) {
      if (!Number.isNaN(Number(tok))) {
        output.push(tok);
      } else if (tok === "(") {
        ops.push(tok);
      } else if (tok === ")") {
        while (ops.length && ops[ops.length - 1] !== "(") {
          output.push(ops.pop()!);
        }
        if (ops.pop() !== "(") return "Error";
      } else if (tok in prec) {
        while (ops.length && ops[ops.length - 1] in prec && prec[ops[ops.length - 1]] >= prec[tok]) {
          output.push(ops.pop()!);
        }
        ops.push(tok);
      } else {
        return "Error";
      }
    }
    while (ops.length) {
      const op = ops.pop()!;
      if (op === "(") return "Error";
      output.push(op);
    }

    const stack: number[] = [];
    for (const tok of output) {
      if (!Number.isNaN(Number(tok))) {
        stack.push(Number(tok));
      } else {
        const b = stack.pop();
        const a = stack.pop();
        if (a === undefined || b === undefined) return "Error";
        if (tok === "+") stack.push(a + b);
        else if (tok === "-") stack.push(a - b);
        else if (tok === "*") stack.push(a * b);
        else if (tok === "/") {
          if (b === 0) return "Cannot divide by 0";
          stack.push(a / b);
        }
      }
    }
    if (stack.length !== 1 || !Number.isFinite(stack[0])) return "Error";
    return String(Math.round(stack[0] * 1e10) / 1e10);
  } catch {
    return "Error";
  }
}

export function CalculatorModal({ onClose }: CalculatorModalProps) {
  const [expr, setExpr] = useState("0");
  const [result, setResult] = useState<string | null>(null);

  const handlePress = (key: string) => {
    if (key === "C") {
      setExpr("0");
      setResult(null);
      return;
    }
    if (key === "back") {
      setExpr((prev) => (prev.length <= 1 ? "0" : prev.slice(0, -1)));
      setResult(null);
      return;
    }
    if (key === "=") {
      const val = evaluateExpression(expr);
      setResult(val);
      return;
    }
    setExpr((prev) => {
      if (prev === "0" && /[0-9.]/.test(key)) return key;
      return prev + key;
    });
    setResult(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Calculator"
    >
      <div className="iq-card w-full max-w-xs overflow-hidden rounded-2xl">
        <div className="iq-features-header flex items-center justify-between px-4 py-3 text-white">
          <h2 className="font-display text-sm font-bold">Calculator</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 hover:bg-white/20 transition-colors"
            aria-label="Close calculator"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <div className="rounded-xl border border-blue-200 dark:border-blue-800/60 bg-blue-50/70 dark:bg-slate-900/80 px-3.5 py-3 text-end">
            <p className="font-mono text-xs text-slate-500 dark:text-slate-400 truncate tabular-nums">
              {result !== null ? `${expr} =` : "Expression"}
            </p>
            <p className="font-display text-2xl font-bold text-[#0b2675] dark:text-white truncate tabular-nums">
              {result !== null ? result : expr}
            </p>
          </div>

          <div className="grid grid-cols-4 gap-2">
            {BUTTONS.map((btn) => {
              const isOp = ["÷", "×", "−", "+"].includes(btn);
              const isEq = btn === "=";
              const isClear = btn === "C";
              return (
                <button
                  key={btn}
                  type="button"
                  onClick={() => handlePress(btn)}
                  className={`flex h-11 items-center justify-center rounded-xl text-sm font-semibold transition-all active:scale-95 ${
                    isEq
                      ? "iq-ai-btn text-white"
                      : isOp
                        ? "bg-blue-100 text-blue-700 hover:bg-blue-200 dark:bg-blue-900/50 dark:text-cyan-300"
                        : isClear
                          ? "bg-rose-100 text-rose-600 hover:bg-rose-200 dark:bg-rose-900/40 dark:text-rose-300"
                          : "iq-tile text-[#0c1d52] dark:text-white"
                  }`}
                >
                  {btn === "back" ? <Delete className="h-4 w-4" /> : btn}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
