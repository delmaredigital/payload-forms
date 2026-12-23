import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'

/* Reads the texts out of the source itself, so that nobody has to keep a list of them. */

export const src = resolve(import.meta.dirname, '../../src')
export const filesIn = (...parts: string[]) => parts.flatMap((part) => (readdirSync(join(src, part), { recursive: true }) as string[]).filter((file) => /\.tsx?$/.test(file) && !file.startsWith('languages')).map((file) => join(src, part, file)))
const parse = (file: string, code = readFileSync(file, 'utf8')) => ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
const where = (node: ts.Node) => `${relative(src, node.getSourceFile().fileName)}:${node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1}`

const unwrap = (node: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ? unwrap(node.expression) : node)
/** What an expression can be, when that is written out: also both sides of `a ? 'x' : 'y'` and of `a ?? 'x'`. */
function literals(node: ts.Expression): string[] {
  const inner = unwrap(node)
  if (ts.isStringLiteralLike(inner)) return [inner.text]
  if (ts.isConditionalExpression(inner)) return [...literals(inner.whenTrue), ...literals(inner.whenFalse)]
  if (ts.isBinaryExpression(inner) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(inner.operatorToken.kind)) return literals(inner.right)
  if (ts.isObjectLiteralExpression(inner)) return inner.properties.flatMap((one) => (ts.isPropertyAssignment(one) && one.name.getText() === 'other' ? literals(one.initializer) : []))
  return []
}
/** `t(…)`, `t.rich(…)`, `mark(…)`, and `label(…)` and `tab(…)` of the server. */
function translates(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false
  const name = node.expression.getText()
  return ['t', 'words.t', 't.rich', 'mark', 'label', 'tab'].includes(name)
}

/** Every text in the code that can be translated, with the first place that uses it. */
export function textsUsed(files: readonly string[]): Map<string, string> {
  const found = new Map<string, string>()
  const visit = (node: ts.Node) => {
    if (translates(node) && node.arguments[0]) for (const text of literals(node.arguments[0])) if (!found.has(text)) found.set(text, where(node))
    ts.forEachChild(node, visit)
  }
  for (const file of files) visit(parse(file))
  return found
}

const SHOWN = /^(label|hint|title|placeholder|alt|heading|text|description|note|name|aria-(label|description|roledescription|placeholder|valuetext))$/
const words = (text: string) => /\p{L}{2,}/u.test(text)
/** Looks like something people read: several words, or one that starts with a capital. Not a class, an address or a key on the keyboard. */
const readable = (text: string) => /^\p{Lu}\p{Ll}+$/u.test(text) || (/\p{L}{2,} \p{L}|\p{L}{2,}[.?!…]$/u.test(text) && !/^https?:\S+$/.test(text) && !/^[\w-]*(pfb?|field|btn)[\w-]*( |$)|[{}<>;=]|^\/|^\w+\/|--/.test(text))
/** English that people see, without a way to translate it. */
export function untranslated(file: string, code?: string): string[] {
  const found: string[] = []
  const report = (node: ts.Node, text: string) => { found.push(`${relative(src, file)}: ${text.trim().replace(/\s+/g, ' ')}`) }
  const visit = (node: ts.Node, attribute?: string): void => {
    if (translates(node)) { for (const value of node.arguments.slice(1)) visit(value); return }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return
    // `'use client'`, and what only developers read.
    if ((ts.isExpressionStatement(node) && ts.isStringLiteral(node.expression)) || (ts.isCallExpression(node) && node.expression.getText().startsWith('console.'))) return
    // What is compared, looked up or thrown isn't shown.
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind)) {
      for (const side of [node.left, node.right]) if (!ts.isStringLiteralLike(side)) visit(side)
      return
    }
    if (ts.isNewExpression(node) || (ts.isCallExpression(node) && /^console\.|\.(startsWith|includes|get|has|querySelector\w*|addEventListener|removeEventListener|matchMedia|getAttribute|setAttribute)$|^(use|import)/.test(node.expression.getText()) && node.arguments.every((one) => ts.isStringLiteralLike(one)))) return
    if (ts.isJsxText(node)) { if (words(node.text)) report(node, node.text); return }
    if (ts.isJsxAttribute(node)) {
      const name = node.name.getText()
      if (node.initializer && !/^(className|style|d|key|id|type|role|rel|target|href|src|viewBox|event|autoComplete)$/.test(name)) visit(node.initializer, name)
      else if (node.initializer && ts.isJsxExpression(node.initializer)) ts.forEachChild(node.initializer, (child) => { if (!ts.isStringLiteralLike(child) && !ts.isTemplateExpression(child) && name !== 'className' && name !== 'style') visit(child) })
      return
    }
    if (ts.isPropertyAssignment(node)) return visit(node.initializer, node.name.getText().replace(/['"]/g, ''))
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const text = ts.isTemplateExpression(node) ? [node.head.text, ...node.templateSpans.map(({ literal }) => literal.text)].join('…') : node.text
      // A word between two values, such as in `${taken} of ${max}`.
      const between = ts.isTemplateExpression(node) && /…[^…]*(?<![\p{L}-])\p{L}{2,}(?![\p{L}-])/u.test(text.replace(/^…/, ' …')) && /(^|\s)\p{L}{2,}(\s|$|…)/u.test(text)
      if (readable(text) || between || (attribute && SHOWN.test(attribute) && attribute !== 'name' && !/^https?:\S+$/.test(text) && /\p{L}{3,}/u.test(text) && !/^[a-z]+([A-Z]\w*)?$/.test(text))) report(node, text)
      if (ts.isTemplateExpression(node)) for (const { expression } of node.templateSpans) visit(expression)
      return
    }
    ts.forEachChild(node, (child) => visit(child, ts.isBlock(node) ? undefined : attribute))
  }
  visit(parse(file, code))
  return found
}

/** The English sentences that the core and the server can say. What is filled in shows as `{}`. */
export function sentences(files: readonly string[]): Map<string, string> {
  const found = new Map<string, string>()
  const say = (node: ts.Node): string[] => {
    if (ts.isStringLiteralLike(node)) return [node.text]
    if (ts.isTemplateExpression(node)) return node.templateSpans.reduce<string[]>((before, { expression, literal }) => {
      const inner = unwrap(expression)
      const values = ts.isConditionalExpression(inner) && literals(inner).length === 2 ? literals(inner) : ['{}']
      return before.flatMap((start) => values.map((value) => start + value + literal.text))
    }, [node.head.text])
    return []
  }
  const visit = (node: ts.Node): void => {
    // For developers, in the log or while the site starts.
    if (ts.isCallExpression(node) && /^console\.|logger|^fail$|^warn$/.test(node.expression.getText())) return
    if (ts.isNewExpression(node) && node.expression.getText() === 'Error') return
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || translates(node)) return
    for (const text of say(node).map((one) => one.trim())) if (/^[\p{L}“{].*\p{L}.* .*[.?!]$/su.test(text) && !found.has(text)) found.set(text, where(node))
    ts.forEachChild(node, visit)
  }
  for (const file of files) visit(parse(file))
  return found
}
