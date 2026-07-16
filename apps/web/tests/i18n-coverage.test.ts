import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import ts from "typescript";

import { ZH_DICT } from "@/lib/i18nDict";

const packageRoot = fs.existsSync(path.join(process.cwd(), "app"))
  ? process.cwd()
  : path.join(process.cwd(), "apps", "web");

function sourceFiles(): string[] {
  const files: string[] = [];
  const walk = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
      } else if (entry.name.endsWith(".tsx")) {
        files.push(absolute);
      }
    }
  };
  walk(path.join(packageRoot, "app"));
  walk(path.join(packageRoot, "components"));
  return files.sort();
}

function displayPath(file: string): string {
  return path.relative(packageRoot, file);
}

function lineNumber(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function jsxTagName(element: ts.JsxElement): string {
  return element.openingElement.tagName.getText(element.getSourceFile());
}

function isCodeLiteral(node: ts.Node): boolean {
  const parent = node.parent;
  return Boolean(
    parent &&
      ts.isJsxElement(parent) &&
      ["code", "kbd", "style"].includes(jsxTagName(parent)),
  );
}

function visibleEnglish(value: string): boolean {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!/[A-Za-z]{2}/.test(normalized)) return false;
  if (/^https?:\/\//.test(normalized) || normalized.startsWith("/assets/")) return false;
  return !new Set([
    "ParkourForge",
    "AI",
    "CTA",
    "Dapital",
    "EN",
    "Cluely",
    "GIF",
    "InterviewCoder",
    "MP4",
    "TL",
    "URL",
  ]).has(normalized);
}

function expressionStrings(expression: ts.Expression): string[] {
  if (ts.isStringLiteralLike(expression)) return [expression.text];
  if (ts.isConditionalExpression(expression)) {
    return [
      ...expressionStrings(expression.whenTrue),
      ...expressionStrings(expression.whenFalse),
    ];
  }
  if (ts.isTemplateExpression(expression)) {
    return [expression.head.text, ...expression.templateSpans.map((span) => span.literal.text)];
  }
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return [...expressionStrings(expression.left), ...expressionStrings(expression.right)];
  }
  return [];
}

describe("Chinese UI coverage", () => {
  it("has a Chinese dictionary entry for every literal translation key", () => {
    const missing: string[] = [];
    for (const file of sourceFiles()) {
      const source = ts.createSourceFile(
        file,
        fs.readFileSync(file, "utf8"),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );
      const visit = (node: ts.Node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === "t" &&
          node.arguments[0] &&
          ts.isStringLiteralLike(node.arguments[0]) &&
          !(node.arguments[0].text in ZH_DICT)
        ) {
          missing.push(`${displayPath(file)}:${lineNumber(source, node)} ${JSON.stringify(node.arguments[0].text)}`);
        }
        if (ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node)) {
          const opening = ts.isJsxElement(node) ? node.openingElement : node;
          if (opening.tagName.getText(source) === "TranslatedText") {
            const value = opening.attributes.properties.find(
              (property) => ts.isJsxAttribute(property) && property.name.getText(source) === "value",
            );
            if (
              value &&
              ts.isJsxAttribute(value) &&
              value.initializer &&
              ts.isStringLiteral(value.initializer) &&
              !(value.initializer.text in ZH_DICT)
            ) {
              missing.push(`${displayPath(file)}:${lineNumber(source, value)} ${JSON.stringify(value.initializer.text)}`);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    assert.deepEqual(missing, []);
  });

  it("does not leave operator-facing English literals outside translation controls", () => {
    const violations: string[] = [];
    for (const file of sourceFiles()) {
      const source = ts.createSourceFile(
        file,
        fs.readFileSync(file, "utf8"),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );
      const report = (node: ts.Node, value: string) => {
        if (visibleEnglish(value) && !isCodeLiteral(node)) {
          violations.push(`${displayPath(file)}:${lineNumber(source, node)} ${JSON.stringify(value.replace(/\s+/g, " ").trim())}`);
        }
      };
      const visit = (node: ts.Node) => {
        if (ts.isJsxText(node)) report(node, node.text);
        if (
          ts.isJsxAttribute(node) &&
          ["aria-label", "placeholder", "title"].includes(node.name.getText(source)) &&
          node.initializer &&
          ts.isStringLiteral(node.initializer)
        ) {
          report(node, node.initializer.text);
        }
        if (
          ts.isJsxExpression(node) &&
          !ts.isJsxAttribute(node.parent) &&
          node.expression
        ) {
          for (const value of expressionStrings(node.expression)) report(node, value);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    assert.deepEqual(violations, []);
  });

  it("uses beginner-readable Chinese for core operator terminology", () => {
    const coreKeys = [
      "Script or remix",
      "Remix",
      "Source-video remix",
      "Web app",
      "Remix video worker",
      "Hard Ad Library",
      "Upload Hard Ad",
      "Browse finished videos by Remix, Exclusive client batch, and Production output.",
      "Failed QA",
      "All QA states",
      "Queue source discovery, script generation, render prep, upload, and posting review for the Daily100 runner only.",
      "Daily100 and service workers",
      "Next.js dashboard and API routes are serving this page.",
      "The video passed SOP and is ready for the next step.",
      "Choose a URL, idea, or finished script. Studio will turn it into a clean cut and a directed B-roll cut.",
      "Hook, proof, tension, late product bridge, CTA.",
    ];
    const prohibited = /\b(?:remix|worker|studio|hard ad|exclusive|production|qa|sop|b-roll|url|web app|next\.js)\b/i;
    const violations = coreKeys
      .map((key) => ({ key, value: ZH_DICT[key] }))
      .filter(({ value }) => !value || prohibited.test(value));
    assert.deepEqual(violations, []);
  });
});
