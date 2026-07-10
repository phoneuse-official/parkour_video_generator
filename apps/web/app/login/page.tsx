"use client";

import { FormEvent, Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { LockKeyhole, LogIn, Zap } from "lucide-react";
import { LanguageProvider, useLanguage, useT } from "@/lib/i18n";

function safeNext(value: string | null): string {
  return value?.startsWith("/") && !value.startsWith("//") ? value : "/command-center";
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const t = useT();
  const { lang, setLang } = useLanguage();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(payload.error || `Login failed (HTTP ${response.status}).`);
      router.replace(safeNext(searchParams.get("next")));
      router.refresh();
    } catch (reason) {
      setError(lang === "zh"
        ? t("Sign-in failed. Check the email and password.")
        : reason instanceof Error ? reason.message : "Login failed.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-5">
      <section className="w-full max-w-sm rounded-lg border border-border bg-card p-6 shadow-xl">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Zap className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold">ParkourForge</h1>
            <p className="text-xs text-muted-foreground">{t("Operator console")}</p>
          </div>
          <div className="ml-auto inline-flex rounded-md border border-border p-0.5 text-[11px]">
            <button
              type="button"
              className={`rounded px-2 py-1 ${lang === "en" ? "bg-muted text-foreground" : "text-muted-foreground"}`}
              onClick={() => setLang("en")}
            >
              EN
            </button>
            <button
              type="button"
              className={`rounded px-2 py-1 ${lang === "zh" ? "bg-muted text-foreground" : "text-muted-foreground"}`}
              onClick={() => setLang("zh")}
            >
              中文
            </button>
          </div>
        </div>
        <div className="mb-5 flex items-start gap-3 rounded-md border border-border bg-background p-3">
          <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-blue-400" />
          <p className="text-xs leading-5 text-muted-foreground">{t("Sign in with the operator account to access queues, generation, renders, and downloads.")}</p>
        </div>
        <form className="grid gap-4" onSubmit={submit}>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("Email")}
            <input className="h-10 rounded-md border border-border bg-background px-3 text-sm outline-none focus:border-blue-500" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} />
          </label>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("Password")}
            <input className="h-10 rounded-md border border-border bg-background px-3 text-sm outline-none focus:border-blue-500" type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
          </label>
          {error && <p className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</p>}
          <button className="flex h-10 items-center justify-center gap-2 rounded-md bg-blue-600 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-wait disabled:opacity-60" disabled={submitting} type="submit">
            <LogIn className="h-4 w-4" />
            {submitting ? t("Signing in...") : t("Sign in")}
          </button>
        </form>
      </section>
    </main>
  );
}

export default function LoginPage() {
  return (
    <LanguageProvider>
      <Suspense fallback={<main className="min-h-screen bg-background" />}>
        <LoginForm />
      </Suspense>
    </LanguageProvider>
  );
}
