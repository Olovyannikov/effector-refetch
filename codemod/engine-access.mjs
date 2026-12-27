import { Node, SyntaxKind, VariableDeclarationKind } from 'ts-morph';

const target = 'effector-refetch';
const operators = new Map([
  ['setTimeout', 'timeout'],
  ['setDebounce', 'debounce'],
  ['setStrategy', 'concurrency'],
  ['setLaneKey', 'concurrency'],
  ['setBarrier', 'applyBarrier'],
  ['setRetry', 'retry'],
  ['setCache', 'cache'],
  ['setValidate', 'validate'],
  ['setFallback', 'fallback'],
]);

export function namespaceMember(expr) {
  if (!Node.isPropertyAccessExpression(expr) || !Node.isIdentifier(expr.getExpression())) return;
  const ns = expr.getExpression().getSymbol()?.getDeclarations().find(Node.isNamespaceImport);
  if (ns?.getFirstAncestorByKind(SyntaxKind.ImportDeclaration)?.getModuleSpecifierValue() === target) {
    return expr.getName();
  }
}

// Follow real bindings across files included in the CLI project. Never infer
// operation identity from a variable name or an arbitrary object's "__" field.
function binding(id) {
  if (!Node.isIdentifier(id)) return;
  const symbol = id.getSymbol();
  const decl = (symbol?.getAliasedSymbol() ?? symbol)?.getDeclarations()[0];
  const stmt = decl?.getFirstAncestorByKind(SyntaxKind.VariableStatement);
  if (stmt?.getDeclarationKind() === VariableDeclarationKind.Const) return decl;
}

function initializer(id) {
  const decl = binding(id);
  if (decl && Node.isVariableDeclaration(decl)) return decl.getInitializer();
}

function factoryName(id, importedName) {
  const call = initializer(id);
  if (!call || !Node.isCallExpression(call)) return;
  const callee = call.getExpression();
  const direct = importedName(callee) ?? namespaceMember(callee);
  if (direct) return direct;

  // factory.createQuery(...) or const { createQuery: read } = createQueryFactory()
  const method = binding(callee);
  let factory, name;
  if (Node.isPropertyAccessExpression(callee)) {
    factory = initializer(callee.getExpression());
    name = callee.getName();
  } else if (method && Node.isBindingElement(method) && Node.isObjectBindingPattern(method.getParent())) {
    const decl = method.getParent().getParent();
    if (!Node.isVariableDeclaration(decl)) return;
    factory = decl.getInitializer();
    name = (method.getPropertyNameNode() ?? method.getNameNode()).getText();
  }
  if (factory && Node.isIdentifier(factory)) factory = initializer(factory);
  if (factory && Node.isCallExpression(factory)) {
    const create = factory.getExpression();
    if ((importedName(create) ?? namespaceMember(create)) === 'createQueryFactory') return name;
  }
}

// ResolvedRetry.suppress has a different name in the public retry config.
// A spread or a computed key could override it, so leave those for review.
function retryOptions(arg) {
  if (!Node.isObjectLiteralExpression(arg)) return;
  const props = arg.getProperties();
  if (
    !props.every(
      (prop) =>
        (Node.isPropertyAssignment(prop) || Node.isShorthandPropertyAssignment(prop)) &&
        ['times', 'delay', 'filter', 'suppress'].includes(prop.getName()),
    )
  )
    return;
  if (new Set(props.map((prop) => prop.getName())).size !== props.length) return;
  const suppress = arg.getProperty('suppress');
  if (!suppress || !arg.getProperty('times')) return;
  if (Node.isShorthandPropertyAssignment(suppress)) {
    suppress.replaceWithText('suppressIntermediateErrors: suppress');
  } else {
    suppress.getNameNode().replaceWithText('suppressIntermediateErrors');
  }
  return arg.getText();
}

function operatorArgument(name, arg) {
  if (Node.isSpreadElement(arg)) return;
  if (name === 'setRetry') return retryOptions(arg);
  if (name === 'setStrategy') return `{ strategy: ${arg.getText()} }`;
  if (name === 'setLaneKey') return `{ key: ${arg.getText()} }`;
  if (name === 'setTimeout' || name === 'setDebounce' || name === 'setBarrier') return arg.getText();
  if (name === 'setFallback' && Node.isNullLiteral(arg)) return 'null';
  if (name === 'setCache' && Node.isNullLiteral(arg)) return 'false';
}

function freeNamespace(sf) {
  const used = new Set(sf.getDescendantsOfKind(SyntaxKind.Identifier).map((id) => id.getText()));
  let name = 'refetch';
  for (let i = 2; used.has(name); i++) name = `refetch${i}`;
  return name;
}

function* engineMembers(sf, importedName) {
  for (const engine of sf.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression).reverse()) {
    if (engine.wasForgotten() || engine.getName() !== '__') continue;
    const receiver = engine.getExpression();
    const factory = factoryName(receiver, importedName);
    const query = factory === 'createQuery' || factory === 'createJsonQuery';
    if (!query && factory !== 'createMutation' && factory !== 'createJsonMutation') continue;
    const access = engine.getParent();
    const name = Node.isPropertyAccessExpression(access) ? access.getName() : undefined;
    yield { engine, receiver, query, access, name };
  }
}

// Setters returned void. Operators return the operation, so only migrate
// calls whose return value is discarded.
function standaloneCall(access) {
  const call = access.getParent();
  if (
    !Node.isCallExpression(call) ||
    call.getExpression() !== access ||
    !Node.isExpressionStatement(call.getParent()) ||
    call.getArguments().length !== 1 ||
    access.hasQuestionDotToken() ||
    call.hasQuestionDotToken()
  )
    return;
  return call;
}

export function migrateEngineAccess(sf, importedName, annotate) {
  let namespace;
  for (const { engine, receiver, query, access, name } of engineMembers(sf, importedName)) {
    if (name === 'effect' || name === 'inspect' || (query && (name === 'setData' || name === 'updateData'))) {
      if (engine.hasQuestionDotToken()) access.replaceWithText(`${receiver.getText()}?.${name}`);
      else engine.replaceWithText(receiver.getText());
      continue;
    }
    const operator = operators.get(name);
    if (!operator || engine.hasQuestionDotToken()) continue;
    if (!query && (operator === 'cache' || operator === 'fallback')) continue;
    const call = standaloneCall(access);
    if (!call) continue;
    const arg = operatorArgument(name, call.getArguments()[0]);
    if (arg === undefined) continue;
    namespace ??= freeNamespace(sf);
    call.replaceWithText(`${namespace}.${operator}(${receiver.getText()}, ${arg})`);
  }
  if (namespace) sf.addImportDeclaration({ namespaceImport: namespace, moduleSpecifier: target });

  // Re-read remaining accesses after replacing enclosing calls. A callback
  // inside a migrated retry object can itself contain a removed setter.
  const warnings = new Map();
  for (const { engine, name } of engineMembers(sf, importedName)) {
    if (name && !operators.has(name)) continue;
    const stmt = engine.getFirstAncestor(Node.isStatement);
    if (!stmt) continue;
    if (!warnings.has(stmt)) warnings.set(stmt, new Set());
    warnings
      .get(stmt)
      .add(
        name
          ? `__.${name} was removed — review ${operators.get(name)} settings by hand`
          : 'indirect __ access — review operation members by hand',
      );
  }
  // Apply notes to inner statements before replacing their parents.
  const innerFirst = [...warnings.keys()].sort((a, b) => a.getWidth() - b.getWidth());
  for (const stmt of innerFirst) annotate(stmt, ...warnings.get(stmt));
}
