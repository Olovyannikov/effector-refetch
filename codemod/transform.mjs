import { Node, Project, QuoteKind, SyntaxKind } from 'ts-morph';
import { migrateEngineAccess, namespaceMember } from './engine-access.mjs';

const FARFETCHED = '@farfetched/core';
const TARGET = 'effector-refetch';
const TODO = '// TODO(effector-refetch-codemod):';

// standalone operators that fold into the inline factory config
const FOLDABLE = new Set(['retry', 'cache', 'concurrency', 'timeout']);

// factories whose object-literal config accepts the folded options inline
const FACTORIES = new Set(['createQuery', 'createMutation', 'createJsonQuery', 'createJsonMutation']);

// Names exported by effector-refetch's main entry (values and types). Anything a
// farfetched file imports that is NOT here has no drop-in equivalent — it stays
// on the original import with a TODO instead of becoming a broken import.
const KNOWN_EXPORTS = new Set([
  // factories & composition
  'createQuery',
  'createMutation',
  'createQueryFactory',
  'createInfiniteQuery',
  'combineQueries',
  'connectQuery',
  // operators
  'concurrency',
  'retry',
  'cache',
  'timeout',
  'debounce',
  'fallback',
  'keepFresh',
  'applyBarrier',
  // http & validation
  'createJsonQuery',
  'createJsonMutation',
  'createJsonRequestFx',
  'createRequestFx',
  'HTTP_METHODS',
  'RequestError',
  'normalizeRequestError',
  'isRequestError',
  'isHttpError',
  'isTimeoutError',
  'ValidationError',
  'isValidationError',
  'createContract',
  'zodContract',
  'standardSchemaContract',
  'runtypesContract',
  'ioTsContract',
  'superstructContract',
  'typedContract',
  // cache & data access
  '$queryCache',
  'inMemoryCache',
  'localStorageCache',
  'sessionStorageCache',
  'voidCache',
  'dehydrate',
  'hydrate',
  'getQueryData',
  'setQueryData',
  // browser / barriers / routing / triggers
  'refetchOnWindowFocus',
  'refetchOnReconnect',
  'createNetworkBarrier',
  'createBarrier',
  'attachToRoute',
  'isTrigger',
  // invalidation & updates
  'invalidate',
  'invalidateTag',
  'update',
  'optimisticUpdate',
  // misc
  'linearDelay',
  'exponentialDelay',
  '$queryDefaults',
  'setQueryDefaults',
  'attachQueryLogger',
  'stableStringify',
  // common shared type names
  'Query',
  'Mutation',
  'Contract',
  'RetryConfig',
  'CacheConfig',
  'ConcurrencyStrategy',
  'Trigger',
  'Barrier',
]);

// @farfetched/atomic-router: chainRoute helpers that map onto attachToRoute
const ROUTER_PKG = '@farfetched/atomic-router';
const CHAIN_HELPERS = new Set(['startChain', 'freshChain']);

// farfetched validation adapters -> same-name (or renamed) main-entry exports
const CONTRACT_PACKAGES = {
  '@farfetched/zod': { zodContract: 'zodContract' },
  '@farfetched/io-ts': { ioTsContract: 'ioTsContract' },
  '@farfetched/runtypes': { runtypeContract: 'runtypesContract', runtypesContract: 'runtypesContract' },
  '@farfetched/superstruct': { superstructContract: 'superstructContract' },
  '@farfetched/typed-contracts': { typedContract: 'typedContract' },
};

// farfetched `Time` strings ('5min', '1h', …) — effector-refetch wants numbers
const TIME_WARNING = "farfetched Time strings ('5min') must become numbers (ms)";
const TIME_STRING = /['"`]\s*\d+\s*(ms|sec|min|h|d)\s*['"`]/;

// Keep the standalone CLI in sync with ResponseFormat in src/json-query.ts.
const RESPONSE_FORMATS = ['json', 'text', 'blob', 'arrayBuffer'];

function stringLiteral(node) {
  if (node && (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node))) {
    return node.getLiteralText();
  }
}

// Do not evaluate variables or calls. Leave their values for the application's typecheck.
function unsupportedFormat(value) {
  if (!value) return false;
  if (
    Node.isAsExpression(value) ||
    Node.isParenthesizedExpression(value) ||
    Node.isSatisfiesExpression(value) ||
    Node.isTypeAssertion(value)
  ) {
    return unsupportedFormat(value.getExpression());
  }
  if (Node.isLiteralExpression(value)) return !RESPONSE_FORMATS.includes(stringLiteral(value));
  return (
    Node.isObjectLiteralExpression(value) ||
    Node.isArrayLiteralExpression(value) ||
    Node.isNullLiteral(value) ||
    value.isKind(SyntaxKind.TrueKeyword) ||
    value.isKind(SyntaxKind.FalseKeyword)
  );
}

function responseKey(prop) {
  const name = prop.getNameNode?.();
  if (!name) return;
  const key = Node.isComputedPropertyName(name) ? name.getExpression() : name;
  return stringLiteral(key) ?? prop.getName();
}

// Resolve the binding, not the spelling. A parameter named like an imported
// operator, or a same-named function from another library, is unrelated.
function importedName(expression) {
  if (!Node.isIdentifier(expression)) return;
  const spec = expression.getSymbol()?.getDeclarations().find(Node.isImportSpecifier);
  if (!spec || spec.isTypeOnly()) return;
  const source = spec.getImportDeclaration().getModuleSpecifierValue();
  if (source === FARFETCHED || source === TARGET) return spec.getName();
}

// Unwrap only one plain property. Spreads, methods and additional options
// could change the value or have side effects and need manual review.
function singleOption(object, name) {
  if (!object || !Node.isObjectLiteralExpression(object) || object.getProperties().length !== 1) return;
  const prop = object.getProperty(name);
  if (!prop) return;
  if (Node.isShorthandPropertyAssignment(prop)) return prop.getNameNode();
  if (Node.isPropertyAssignment(prop)) return prop.getInitializer();
}

function operatorWarning(name, options) {
  if (!options || !Node.isObjectLiteralExpression(options)) return;
  if (name === 'retry') {
    const bad = ['otherwise', 'mapParams'].filter((key) => options.getProperty(key));
    if (bad.length) return `retry '${bad.join("', '")}' has no equivalent — handle via query.finished.fail`;
  } else if (name === 'concurrency') {
    const extras = options
      .getProperties()
      .map((prop) => prop.getName?.() ?? prop.getText())
      .filter((key) => key !== 'strategy' && key !== 'key');
    if (extras.length) return `'${extras.join("', '")}' has no inline equivalent — wire it by hand`;
  }
}

// Moving a variable read, spread, getter or call into the factory can change
// its value or run it before initialization. Callback bodies run later.
function canMoveOption(node) {
  if (Node.isObjectLiteralExpression(node)) {
    return node
      .getProperties()
      .every(
        (prop) =>
          Node.isPropertyAssignment(prop) &&
          !Node.isComputedPropertyName(prop.getNameNode()) &&
          canMoveOption(prop.getInitializer()),
      );
  }
  return (
    Node.isLiteralExpression(node) ||
    node.isKind(SyntaxKind.TrueKeyword) ||
    node.isKind(SyntaxKind.FalseKeyword) ||
    Node.isNullLiteral(node) ||
    Node.isArrowFunction(node) ||
    Node.isFunctionExpression(node)
  );
}

function canReplaceOption(cfg, existing, name) {
  if (!Node.isPropertyAssignment(existing)) return false;
  const value = existing.getInitializer();
  if (!canMoveOption(value)) return false;
  // A later strategy changes only the strategy, preserving the current lane key.
  if (name === 'concurrency' && Node.isObjectLiteralExpression(value) && value.getProperty('key')) {
    return false;
  }
  // An override at the call site must still win over later spreads or computed keys.
  const props = cfg.getProperties();
  return !props
    .slice(props.indexOf(existing) + 1)
    .some((prop) => Node.isSpreadAssignment(prop) || Node.isComputedPropertyName(prop.getNameNode()));
}

function inlineOption(name, args) {
  if (name === 'cache' && args.length === 1) return 'true';
  const opt = args[1];
  if (args.length !== 2 || operatorWarning(name, opt) || !canMoveOption(opt)) return;
  if (name === 'timeout') {
    const after = Node.isObjectLiteralExpression(opt) ? singleOption(opt, 'after') : opt;
    return after && Node.isNumericLiteral(after) ? after.getText() : undefined;
  }
  if (name === 'concurrency') {
    if (!Node.isObjectLiteralExpression(opt)) return;
    const strategy = opt.getProperty('strategy')?.getInitializer();
    if (!strategy) return;
    if (!opt.getProperty('key')) return strategy.getText();
  }
  return opt.getText();
}

// Replace the statement once. A second replacement would use a forgotten node.
function annotate(stmt, ...messages) {
  const full = stmt.getFullText();
  const fresh = messages.filter((message) => !full.includes(message));
  if (!fresh.length) return false;
  stmt.replaceWithText(`${fresh.map((m) => `${TODO} ${m}`).join('\n')}\n${stmt.getText()}`);
  return true;
}

/**
 * Migrate one ts-morph SourceFile in place. Returns whether anything changed.
 *
 *  - rewrites imports from `@farfetched/core` to `effector-refetch`, keeping names
 *    with no effector-refetch equivalent on the original import (annotated);
 *  - rewrites `@farfetched/{zod,io-ts,runtypes}` contract imports to the main entry;
 *  - folds `retry` / `cache` / `concurrency` / `timeout` operator calls into the
 *    inline config of `createQuery` / `createMutation` / `createJson*` targets
 *    (last call wins, matching farfetched's runtime order), removing the calls
 *    and now-unused imports;
 *  - annotates known-incompatible shapes (`update(q, {...})`, `keepFresh` with
 *    `automatically`, additional barrier options, farfetched `Time` strings,
 *    `retry.otherwise` / `retry.mapParams`) instead of silently migrating them.
 */
export function transformSourceFile(sf) {
  const before = sf.getFullText();
  // An operation may come from another file with no local package import.
  if (before.includes('__')) migrateEngineAccess(sf, importedName, annotate);
  // Avoid asking TypeScript for symbols in unrelated application files.
  if (
    !sf.getImportDeclarations().some((imp) => {
      const source = imp.getModuleSpecifierValue();
      return source === TARGET || source.startsWith('@farfetched/');
    })
  )
    return before !== sf.getFullText();
  let changed = before !== sf.getFullText();

  // 1) validation adapter packages: @farfetched/zod -> effector-refetch (zodContract), …
  for (const imp of sf.getImportDeclarations()) {
    const renames = CONTRACT_PACKAGES[imp.getModuleSpecifierValue()];
    if (!renames) continue;
    const named = imp.getNamedImports();
    const known = named.every((spec) => renames[spec.getName()]);
    if (!known || named.length === 0) {
      annotate(
        imp,
        `no effector-refetch equivalent for this adapter — see createContract / standardSchemaContract`,
      );
      changed = true;
      continue;
    }
    for (const spec of named) {
      const to = renames[spec.getName()];
      // keep local identifiers stable: `runtypeContract` -> `runtypesContract as runtypeContract`
      if (to !== spec.getName() && !spec.getAliasNode()) spec.setAlias(spec.getName());
      if (to !== spec.getName()) spec.setName(to);
    }
    imp.setModuleSpecifier(TARGET);
    changed = true;
  }

  // 1.5) farfetched createJsonQuery / createJsonMutation structural migration:
  //      drop `params: declareParams<T>()`, hoist `response.mapData` / `response.validate`
  //      to the top level and keep the response format and contract together.
  //      Runs before the import split so a now-unused `declareParams` import can vanish.
  for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (call.wasForgotten()) continue;
    const callee = importedName(call.getExpression());
    if (callee !== 'createJsonQuery' && callee !== 'createJsonMutation') continue;
    const cfg = call.getArguments()[0];
    if (!cfg || cfg.getKind() !== SyntaxKind.ObjectLiteralExpression) continue;
    const holder =
      call.getFirstAncestorByKind(SyntaxKind.VariableStatement) ??
      call.getFirstAncestorByKind(SyntaxKind.ExpressionStatement);
    const notes = [];

    const paramsProp = cfg.getProperty('params');
    const paramsInit = paramsProp?.getInitializer?.();
    if (
      paramsInit?.getKind() === SyntaxKind.CallExpression &&
      importedName(paramsInit.getExpression()) === 'declareParams'
    ) {
      const typeArg = paramsInit.getTypeArguments()[0]?.getText() ?? 'Params';
      notes.push(
        `params typing moved to generics — use ${call.getExpression().getText()}<${typeArg}, Response>({ … })`,
      );
      paramsProp.remove();
      changed = true;
    }

    const respProp = cfg.getProperty((p) => responseKey(p) === 'response');
    const resp = respProp?.getInitializer?.();
    if (resp && resp.getKind() === SyntaxKind.ObjectLiteralExpression) {
      for (const key of ['mapData', 'validate']) {
        const prop = resp.getProperty((p) => responseKey(p) === key);
        const init = prop?.getInitializer?.();
        if (!init) continue;
        if (init.getKind() === SyntaxKind.ObjectLiteralExpression) {
          // farfetched's sourced form `{ source, fn }` — combine the store by hand
          notes.push(`response.${key} with { source } has no equivalent — read the store in the ${key} fn`);
          continue;
        }
        if (cfg.getProperty((p) => responseKey(p) === key)) {
          notes.push(`response.${key} conflicts with the top-level ${key} — choose one by hand`);
          continue;
        }
        cfg.addPropertyAssignment({ name: key, initializer: init.getText() });
        prop.remove();
        changed = true;
      }
      const leftover = [];
      for (const prop of resp.getProperties()) {
        const key = responseKey(prop);
        if (key === 'format') {
          if (unsupportedFormat(prop.getInitializer?.())) {
            notes.push(`response.format must be one of ${RESPONSE_FORMATS.join(', ')}`);
          }
        } else if (key && key !== 'contract' && key !== 'mapData' && key !== 'validate') {
          leftover.push(prop.getName());
        }
      }
      if (leftover.length > 0)
        notes.push(`response.${leftover.join(' / response.')} has no equivalent — migrate by hand`);
      if (resp.getProperties().length === 0) {
        respProp.remove();
        changed = true;
      }
    }

    if (holder && notes.length && annotate(holder, ...notes)) changed = true;
  }

  // 2) @farfetched/core -> effector-refetch, but only for names that exist there.
  //    Unknown names (declareParams, attachOperation, …) stay behind, annotated;
  //    unknown names with no remaining references (e.g. a dropped `declareParams`)
  //    are removed outright.
  const legacyBindings = new Set();
  for (const imp of sf.getImportDeclarations()) {
    if (imp.getModuleSpecifierValue() !== FARFETCHED) continue;
    const named = imp.getNamedImports();
    for (const spec of named) legacyBindings.add((spec.getAliasNode() ?? spec.getNameNode()).getText());
    for (const spec of named.filter((s) => !KNOWN_EXPORTS.has(s.getName()))) {
      const local = spec.getAliasNode()?.getText() ?? spec.getName();
      const uses = sf
        .getDescendantsOfKind(SyntaxKind.Identifier)
        .filter((id) => id.getText() === local && !Node.isImportSpecifier(id.getParent())).length;
      if (uses === 0) {
        spec.remove();
        changed = true;
      }
    }
    const remaining = imp.getNamedImports();
    if (remaining.length === 0 && named.length > 0 && !imp.getDefaultImport() && !imp.getNamespaceImport()) {
      imp.remove(); // every named import was unknown and unreferenced
      changed = true;
      continue;
    }
    const unknown = remaining.filter((spec) => !KNOWN_EXPORTS.has(spec.getName()));
    if (unknown.length === 0 || remaining.length === 0) {
      imp.setModuleSpecifier(TARGET);
    } else {
      const movable = remaining.filter((spec) => KNOWN_EXPORTS.has(spec.getName()));
      if (movable.length > 0) {
        sf.insertImportDeclaration(imp.getChildIndex(), {
          moduleSpecifier: TARGET,
          namedImports: movable.map((spec) => spec.getStructure()),
        });
        for (const spec of movable) spec.remove();
      }
      annotate(
        imp,
        `${unknown.map((s) => s.getName()).join(', ')} — no effector-refetch equivalent, migrate by hand`,
      );
    }
    changed = true;
  }

  // 2.5) @farfetched/atomic-router: `chainRoute({ route, ...startChain(q) })` ->
  //      `attachToRoute({ route, query })` when the chained route is unused (the wiring
  //      pattern). A chained route that IS used gates its opening on the query settling —
  //      attachToRoute has no such gate, so those are annotated, not rewritten.
  let needAttachToRoute = false;
  const routerImport = sf.getImportDeclarations().find((imp) => imp.getModuleSpecifierValue() === ROUTER_PKG);
  if (routerImport) {
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (call.wasForgotten()) continue;
      if (call.getExpression().getText() !== 'chainRoute') continue;
      const cfg = call.getArguments()[0];
      if (!cfg || cfg.getKind() !== SyntaxKind.ObjectLiteralExpression) continue;

      const spread = cfg
        .getProperties()
        .find(
          (p) =>
            Node.isSpreadAssignment(p) &&
            p.getExpression().getKind() === SyntaxKind.CallExpression &&
            CHAIN_HELPERS.has(p.getExpression().getExpression().getText()),
        );
      if (!spread) continue;
      const helper = spread.getExpression().getExpression().getText();
      const queryText = spread.getExpression().getArguments()[0]?.getText();
      const routeText = cfg.getProperty('route')?.getInitializer?.()?.getText() ?? 'route';
      const stmt =
        call.getFirstAncestorByKind(SyntaxKind.ExpressionStatement) ??
        call.getFirstAncestorByKind(SyntaxKind.VariableStatement);
      if (!stmt || !queryText) continue;

      const bare = stmt.getKind() === SyntaxKind.ExpressionStatement && stmt.getExpression() === call;
      const simple = cfg.getProperties().length === 2 && cfg.getProperty('route');
      if (bare && simple) {
        const note =
          helper === 'freshChain'
            ? `${TODO} freshChain refetched only when stale — attachToRoute restarts on every open; pair the query with cache({ staleAfter }) to keep that behavior\n`
            : '';
        stmt.replaceWithText(`${note}attachToRoute({ route: ${routeText}, query: ${queryText} });`);
        needAttachToRoute = true;
        changed = true;
      } else {
        if (
          annotate(
            stmt,
            `chainRoute(...${helper}(q)) gates the route on the query settling — attachToRoute({ route, query }) starts/resets without gating; rewrite by hand (docs: /recipes/router)`,
          )
        )
          changed = true;
      }
    }

    // prune helper imports that the rewrites made unreferenced
    const countRefs = (local) =>
      sf
        .getDescendantsOfKind(SyntaxKind.Identifier)
        .filter((id) => id.getText() === local && !Node.isImportSpecifier(id.getParent())).length;
    if (!routerImport.wasForgotten()) {
      for (const spec of routerImport.getNamedImports()) {
        if (
          CHAIN_HELPERS.has(spec.getName()) &&
          countRefs(spec.getAliasNode()?.getText() ?? spec.getName()) === 0
        ) {
          spec.remove();
          changed = true;
        }
      }
      if (
        routerImport.getNamedImports().length === 0 &&
        !routerImport.getDefaultImport() &&
        !routerImport.getNamespaceImport()
      ) {
        routerImport.remove();
        changed = true;
      } else if (routerImport.getNamedImports().length > 0) {
        annotate(
          routerImport,
          `left-over @farfetched/atomic-router usage — see attachToRoute (docs: /recipes/router)`,
        );
        changed = true;
      }
    }
    // `chainRoute` itself came from atomic-router — drop it too once unreferenced
    for (const imp of sf.getImportDeclarations()) {
      if (imp.getModuleSpecifierValue() !== 'atomic-router') continue;
      for (const spec of imp.getNamedImports()) {
        if (
          spec.getName() === 'chainRoute' &&
          countRefs(spec.getAliasNode()?.getText() ?? 'chainRoute') === 0
        ) {
          spec.remove();
          changed = true;
        }
      }
      if (imp.getNamedImports().length === 0 && !imp.getDefaultImport() && !imp.getNamespaceImport()) {
        imp.remove();
        changed = true;
      }
    }
    if (needAttachToRoute) {
      const target = sf.getImportDeclarations().find((imp) => imp.getModuleSpecifierValue() === TARGET);
      if (target && !target.getNamedImports().some((s) => s.getName() === 'attachToRoute')) {
        target.addNamedImport('attachToRoute');
      } else if (!target) {
        sf.insertImportDeclaration(0, { moduleSpecifier: TARGET, namedImports: ['attachToRoute'] });
      }
    }
  }

  // 3) map `const q = createQuery({ … })` (and mutation / json factories) to the config literal
  const configs = new Map();
  for (const vd of sf.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
    const init = vd.getInitializer();
    if (!init || init.getKind() !== SyntaxKind.CallExpression) continue;
    if (!FACTORIES.has(importedName(init.getExpression()))) continue;
    const arg = init.getArguments()[0];
    if (arg && arg.getKind() === SyntaxKind.ObjectLiteralExpression) configs.set(vd, arg);
  }

  // 4) fold operator expression-statements into the matching config (last call wins)
  // configs stay live while folding; Time-string warnings are applied afterwards
  // (annotate() rewrites the statement text, which would invalidate the literal)
  const timeWarnings = new Set();
  // Once an operator stays at its call site, moving a later call ahead
  // of it would reverse which setting wins. Track each operator separately.
  const standalone = new Map([...FOLDABLE].map((name) => [name, new Set()]));

  for (const stmt of sf.getStatements()) {
    if (stmt.getKind() !== SyntaxKind.ExpressionStatement) continue;
    const call = stmt.getExpression();
    if (call.getKind() !== SyntaxKind.CallExpression) continue;
    const member = namespaceMember(call.getExpression());
    const name = member ?? importedName(call.getExpression());
    if (!FOLDABLE.has(name)) continue;

    const args = call.getArguments();
    if (!args[0] || !Node.isIdentifier(args[0])) continue;
    const target = args[0].getSymbol()?.getDeclarations().find(Node.isVariableDeclaration);
    const cfg = configs.get(target);
    if (!cfg) continue; // A standalone timeout still needs its positional argument below.

    const retained = standalone.get(name);
    // Namespace calls include migrated engine setters. Keep them at the
    // original statement and prevent later overrides from moving ahead.
    if (member) retained.add(cfg);
    if (retained.has(cfg)) continue;
    const existing = cfg.getProperty(name);
    const initializer = inlineOption(name, args);
    if (initializer === undefined || (existing && !canReplaceOption(cfg, existing, name))) {
      retained.add(cfg);
      continue;
    }
    if (TIME_STRING.test(initializer)) timeWarnings.add(cfg);
    if (existing) existing.setInitializer(initializer);
    else cfg.addPropertyAssignment({ name, initializer });
    stmt.remove();
    changed = true;
  }
  for (const cfg of timeWarnings) {
    const holder = cfg.getFirstAncestorByKind(SyntaxKind.VariableStatement);
    if (holder && annotate(holder, TIME_WARNING)) changed = true;
  }

  // 5) Standalone calls, including queries imported from other files. Visit
  // inner calls first and add notes last so rewriting an enclosing statement
  // cannot invalidate nodes that still need migrating.
  const warnings = new Map();
  for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression).reverse()) {
    if (call.wasForgotten()) continue;
    const callee = importedName(call.getExpression());
    if (!callee) continue;
    const args = call.getArguments();
    const stmt = call.getFirstAncestor(Node.isStatement);
    if (!stmt) continue;
    const warn = (message) => {
      if (!warnings.has(stmt)) warnings.set(stmt, new Set());
      warnings.get(stmt).add(message);
    };
    const options = args[1];
    // An opaque argument in the old API may hide a wrapper. An already
    // positional call in effector-refetch is valid on every subsequent pass.
    const legacy = legacyBindings.has(call.getExpression().getText());
    if ((callee === 'cache' || callee === 'retry') && TIME_STRING.test(options?.getText() ?? '')) {
      warn(TIME_WARNING);
    }
    const warning = operatorWarning(callee, options);
    if (warning) warn(warning);
    else if (callee === 'update' && args.length === 2) {
      warn(`effector-refetch update() takes { query, on, fn } — rewrite this call`);
    } else if (callee === 'keepFresh' && options && Node.isObjectLiteralExpression(options)) {
      if (options.getProperty('automatically'))
        warn(`'automatically' has no equivalent — pass { source } or { triggers } instead`);
    } else if (callee === 'createBarrier' && args[0] && Node.isObjectLiteralExpression(args[0])) {
      const known = args[0].getProperties().every((prop) => {
        if (!Node.isPropertyAssignment(prop) && !Node.isShorthandPropertyAssignment(prop)) return false;
        if (!['active', 'perform'].includes(prop.getName())) return false;
        return !Node.isPropertyAssignment(prop) || !Node.isObjectLiteralExpression(prop.getInitializer());
      });
      if (!known)
        warn('createBarrier expects active (boolean or store) and perform (effect) — review options by hand');
    } else if (callee === 'applyBarrier' || callee === 'timeout') {
      const timeout = callee === 'timeout';
      const inner = singleOption(options, timeout ? 'after' : 'barrier');
      if (timeout && TIME_STRING.test(options?.getText() ?? '')) {
        warn(TIME_WARNING);
      } else if (args.length === 2 && inner && !Node.isObjectLiteralExpression(inner)) {
        options.replaceWithText(inner.getText());
        changed = true;
      } else if (
        args.length !== 2 ||
        Node.isObjectLiteralExpression(options) ||
        (legacy && !(timeout && Node.isNumericLiteral(options)))
      ) {
        warn(
          timeout
            ? 'timeout takes (query, ms) — review options by hand'
            : 'applyBarrier takes (query, barrier) — review options by hand',
        );
      }
    }
  }
  for (const [stmt, messages] of warnings) {
    if (annotate(stmt, ...messages)) changed = true;
  }

  // 6) drop operator names from the import if they are no longer referenced
  for (const imp of sf.getImportDeclarations()) {
    if (imp.getModuleSpecifierValue() !== TARGET) continue;
    for (const spec of imp.getNamedImports()) {
      if (!FOLDABLE.has(spec.getName())) continue;
      const local = spec.getAliasNode() ?? spec.getNameNode();
      // Include shorthand values and re-exports, exclude the import itself.
      const used = local
        .findReferencesAsNodes()
        .some((ref) => ref.getSourceFile() === sf && !Node.isImportSpecifier(ref.getParent()));
      if (!used) {
        spec.remove();
        changed = true;
      }
    }
    if (imp.getNamedImports().length === 0 && !imp.getDefaultImport() && !imp.getNamespaceImport()) {
      imp.remove();
      changed = true;
    }
  }

  return changed && before !== sf.getFullText();
}

/** Transform a code string and return the result (used by tests). */
export function migrateCode(code, fileName = 'input.tsx') {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { noLib: true, types: [] },
    manipulationSettings: { quoteKind: QuoteKind.Single },
  });
  const sf = project.createSourceFile(fileName, code, { overwrite: true });
  transformSourceFile(sf);
  return sf.getFullText();
}
