import {
  NodeFlags,
  SyntaxKind,
  getCombinedNodeFlags,
  getLeadingCommentRanges,
  getTrailingCommentRanges,
  isArrowFunction,
  isAsExpression,
  isBinaryExpression,
  isBlock,
  isCallExpression,
  isCatchClause,
  isEmptyStatement,
  isExpressionStatement,
  isFunctionDeclaration,
  isFunctionExpression,
  isIdentifier,
  isIfStatement,
  isLiteralExpression,
  isParenthesizedExpression,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isReturnStatement,
  isThrowStatement,
  isVariableDeclaration,
  isVoidExpression,
} from "typescript/ast";
import type {
  ArrowFunction,
  BindingName,
  Block,
  CommentRange,
  Expression,
  FunctionDeclaration,
  FunctionExpression,
  Identifier,
  Node,
  SourceFile,
  Statement,
} from "typescript/ast";
import type { Checker } from "typescript/sync";

function isJsDoc(node: Node): boolean {
  return node.kind >= SyntaxKind.FirstJSDocNode && node.kind <= SyntaxKind.LastJSDocNode;
}

export function collectComments(sourceFile: SourceFile): Array<string> {
  const text = sourceFile.text;
  const ranges = new Map<number, CommentRange>();
  const jsxTextSpans: Array<readonly [number, number]> = [];

  function visit(node: Node): void {
    const children = node.getChildren(sourceFile).filter((child) => !isJsDoc(child));
    if (children.length > 0) {
      for (const child of children) {
        visit(child);
      }
      return;
    }
    if (node.kind === SyntaxKind.JsxText) {
      jsxTextSpans.push([node.pos, node.end]);
      return;
    }
    for (const range of getLeadingCommentRanges(text, node.pos) ?? []) {
      ranges.set(range.pos, range);
    }
    for (const range of getTrailingCommentRanges(text, node.end) ?? []) {
      ranges.set(range.pos, range);
    }
  }

  visit(sourceFile);
  return [...ranges.values()]
    .filter((range) => !jsxTextSpans.some(([start, end]) => range.pos >= start && range.pos < end))
    .sort((a, b) => a.pos - b.pos)
    .map((range) => text.slice(range.pos, range.end));
}

type InlineFunction = ArrowFunction | FunctionExpression;
type Handler = InlineFunction | FunctionDeclaration;
export type ResolveHandler = (reference: Identifier) => Handler | undefined;
type Completion = "continues" | "returns" | "throws";

interface Scenario {
  readonly bound: string | undefined;
  readonly isError: boolean;
}

const BOOLEAN_COMPARISONS: ReadonlyMap<SyntaxKind, boolean> = new Map([
  [SyntaxKind.EqualsEqualsEqualsToken, true],
  [SyntaxKind.EqualsEqualsToken, true],
  [SyntaxKind.ExclamationEqualsEqualsToken, false],
  [SyntaxKind.ExclamationEqualsToken, false],
]);

function unwrapParentheses(expression: Expression): Expression {
  let current = expression;
  while (isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

function refersTo(expression: Expression, name: string | undefined): boolean {
  const value = unwrapParentheses(expression);
  return name !== undefined && isIdentifier(value) && value.text === name;
}

function booleanLiteral(expression: Expression): boolean | undefined {
  const value = unwrapParentheses(expression);
  if (value.kind === SyntaxKind.TrueKeyword) {
    return true;
  }
  if (value.kind === SyntaxKind.FalseKeyword) {
    return false;
  }
  return undefined;
}

function cannotHaveEffect(expression: Expression): boolean {
  const value = unwrapParentheses(expression);
  return (
    isIdentifier(value) ||
    isLiteralExpression(value) ||
    value.kind === SyntaxKind.NullKeyword ||
    booleanLiteral(value) !== undefined
  );
}

function isVoidWithoutEffect(expression: Expression): boolean {
  const value = unwrapParentheses(expression);
  return isVoidExpression(value) && cannotHaveEffect(value.expression);
}

function isNothing(expression: Expression): boolean {
  const value = unwrapParentheses(expression);
  return (
    value.kind === SyntaxKind.NullKeyword ||
    refersTo(value, "undefined") ||
    isVoidWithoutEffect(value)
  );
}

function isErrorConstructor(expression: Expression): boolean {
  const value = unwrapParentheses(expression);
  if (!isPropertyAccessExpression(value)) {
    return refersTo(value, "Error");
  }
  return value.name.text === "Error" && refersTo(value.expression, "globalThis");
}

function evaluateErrorTest(condition: Expression, scenario: Scenario): boolean | undefined {
  const test = unwrapParentheses(condition);
  if (isPrefixUnaryExpression(test)) {
    if (test.operator !== SyntaxKind.ExclamationToken) {
      return undefined;
    }
    const operand = evaluateErrorTest(test.operand, scenario);
    return operand === undefined ? undefined : !operand;
  }
  if (!isBinaryExpression(test)) {
    return undefined;
  }
  if (test.operatorToken.kind === SyntaxKind.InstanceOfKeyword) {
    return refersTo(test.left, scenario.bound) && isErrorConstructor(test.right)
      ? scenario.isError
      : undefined;
  }
  const expectsEqual = BOOLEAN_COMPARISONS.get(test.operatorToken.kind);
  const rightLiteral = booleanLiteral(test.right);
  const literal = rightLiteral ?? booleanLiteral(test.left);
  if (expectsEqual === undefined || literal === undefined) {
    return undefined;
  }
  const compared = evaluateErrorTest(rightLiteral === undefined ? test.right : test.left, scenario);
  return compared === undefined ? undefined : (compared === literal) === expectsEqual;
}

function completionOf(statement: Statement, scenario: Scenario): Completion | undefined {
  if (isEmptyStatement(statement)) {
    return "continues";
  }
  if (isBlock(statement)) {
    return completionOfAll(statement.statements, scenario);
  }
  if (isExpressionStatement(statement)) {
    return isVoidWithoutEffect(statement.expression) ? "continues" : undefined;
  }
  if (isThrowStatement(statement)) {
    return refersTo(statement.expression, scenario.bound) ? "throws" : undefined;
  }
  if (isReturnStatement(statement)) {
    return statement.expression === undefined || isNothing(statement.expression)
      ? "returns"
      : undefined;
  }
  if (!isIfStatement(statement)) {
    return undefined;
  }
  const holds = evaluateErrorTest(statement.expression, scenario);
  if (holds === undefined) {
    return undefined;
  }
  const taken = holds ? statement.thenStatement : statement.elseStatement;
  return taken === undefined ? "continues" : completionOf(taken, scenario);
}

function completionOfAll(
  statements: ReadonlyArray<Statement>,
  scenario: Scenario,
): Completion | undefined {
  for (const statement of statements) {
    const completion = completionOf(statement, scenario);
    if (completion !== "continues") {
      return completion;
    }
  }
  return "continues";
}

function dropsEveryError(
  block: Block,
  binding: BindingName | undefined,
  returnFallsThrough: boolean,
): boolean {
  if (block.statements.length === 0) {
    return false;
  }
  const bound = binding !== undefined && isIdentifier(binding) ? binding.text : undefined;
  const forError = completionOfAll(block.statements, { bound, isError: true });
  const forOther = completionOfAll(block.statements, { bound, isError: false });
  if (forError === undefined || forError === "throws" || forOther === undefined) {
    return false;
  }
  if (returnFallsThrough || forOther === "throws") {
    return true;
  }
  return forError !== "returns" && forOther !== "returns";
}

function isInlineFunction(node: Node): node is InlineFunction {
  return isArrowFunction(node) || isFunctionExpression(node);
}

function rejectionHandler(node: Node): Expression | undefined {
  if (!isCallExpression(node)) {
    return undefined;
  }
  if (!isPropertyAccessExpression(node.expression)) {
    return undefined;
  }
  const method = node.expression.name.text;
  const argument =
    method === "catch" ? node.arguments[0] : method === "then" ? node.arguments[1] : undefined;
  return argument === undefined ? undefined : unwrapParentheses(argument);
}

function returnsNothing(handler: Handler): boolean {
  const body = handler.body;
  if (body === undefined) {
    return false;
  }
  return isBlock(body) ? body.statements.length === 0 : isNothing(body);
}

function disguisesSwallow(handler: Handler): boolean {
  const body = handler.body;
  return (
    body !== undefined && isBlock(body) && dropsEveryError(body, handler.parameters[0]?.name, true)
  );
}

export function declaredHandler(
  reference: Identifier,
  sourceFile: SourceFile,
  checker: Checker,
): Handler | undefined {
  const declaration = checker
    .getSymbolAtPosition(sourceFile.fileName, reference.getStart(sourceFile))
    ?.valueDeclaration?.resolve();
  if (declaration === undefined) {
    return undefined;
  }
  if (isFunctionDeclaration(declaration)) {
    return declaration;
  }
  if (!isVariableDeclaration(declaration) || declaration.initializer === undefined) {
    return undefined;
  }
  if ((getCombinedNodeFlags(declaration) & NodeFlags.Const) === 0) {
    return undefined;
  }
  const initializer = unwrapParentheses(declaration.initializer);
  return isInlineFunction(initializer) ? initializer : undefined;
}

export function isSwallowedRejection(node: Node, resolve: ResolveHandler): boolean {
  const handler = rejectionHandler(node);
  if (handler === undefined) {
    return false;
  }
  if (isInlineFunction(handler)) {
    return returnsNothing(handler);
  }
  const declared = isIdentifier(handler) ? resolve(handler) : undefined;
  return declared !== undefined && (returnsNothing(declared) || disguisesSwallow(declared));
}

export function isDisguisedSwallow(node: Node, sourceFile: SourceFile): boolean {
  if (isCatchClause(node)) {
    if (node.block.statements.length > 0) {
      return dropsEveryError(node.block, node.variableDeclaration?.name, false);
    }
    return (
      sourceFile.text.slice(node.block.getStart(sourceFile) + 1, node.block.end - 1).trim() !== ""
    );
  }
  const handler = rejectionHandler(node);
  return handler !== undefined && isInlineFunction(handler) && disguisesSwallow(handler);
}

export function isDoubleAssertion(node: Node): boolean {
  if (!isAsExpression(node)) {
    return false;
  }
  const inner = unwrapParentheses(node.expression);
  return isAsExpression(inner) && inner.type.kind === SyntaxKind.UnknownKeyword;
}
