// The terminal catalog in the three languages, chosen by the system language.
import { describe, expect, it } from "vitest";
import { LOCALES, MESSAGES, format, pickLocale } from "../src/messages.ts";

const params = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).toSorted();

describe("catálogo do terminal", () => {
  it("toda chave tem en, pt-BR e es-419, com os mesmos parâmetros", () => {
    for (const [key, byLocale] of Object.entries(MESSAGES)) {
      for (const locale of LOCALES) {
        expect(byLocale[locale], `${key} ${locale}`).toEqual(expect.any(String));
        expect(params(byLocale[locale]), `${key} ${locale}`).toEqual(params(byLocale["pt-BR"]));
      }
    }
  });

  it("o idioma vem do sistema: LC_ALL, LC_MESSAGES, LANG; o resto, inglês", () => {
    expect(pickLocale({ LANG: "pt_BR.UTF-8" })).toBe("pt-BR");
    expect(pickLocale({ LANG: "pt_PT.UTF-8" })).toBe("pt-BR");
    expect(pickLocale({ LC_ALL: "es_MX.UTF-8", LANG: "pt_BR.UTF-8" })).toBe("es-419");
    expect(pickLocale({ LC_MESSAGES: "es_AR", LANG: "en_US" })).toBe("es-419");
    expect(pickLocale({ LANG: "de_DE.UTF-8" })).toBe("en");
    expect(pickLocale({ LANG: "C" })).toBe("en");
  });

  it("formata os parâmetros", () => {
    expect(format("en", "node_too_old", { minimum: "22", current: "20.11.0" })).toBe(
      "This Remotra CLI needs Node 22 or newer, and this machine has 20.11.0. Ask the agent to update Node.",
    );
  });

  // In the style of the other lines; en and es-419 follow.
  it("sync_unreadable: a linha aprovada, nos três idiomas", () => {
    const path = { path: "trancada/f.md" };
    expect(format("pt-BR", "sync_unreadable", path)).toBe(
      "Este CLI não conseguiu ler trancada/f.md nesta pasta, e nada foi enviado. Peça ao agente para conferir as permissões e rodar remotra sync de novo.",
    );
    expect(format("en", "sync_unreadable", path)).toBe(
      "This CLI could not read trancada/f.md in this folder, and nothing was sent. Ask the agent to check the permissions and run remotra sync again.",
    );
    expect(format("es-419", "sync_unreadable", path)).toBe(
      "Este CLI no pudo leer trancada/f.md en esta carpeta, y no se envió nada. Pídele al agente que revise los permisos y vuelva a ejecutar remotra sync.",
    );
  });
});
