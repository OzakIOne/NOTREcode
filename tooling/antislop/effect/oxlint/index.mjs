const normalizePath = (value) => String(value).replaceAll("\\", "/");

const pathMatches = (filename, pattern) => {
  const normalizedFilename = normalizePath(filename);
  const normalizedPattern = normalizePath(pattern);
  if (normalizedFilename.includes(normalizedPattern)) return true;
  // A path option names directory segments, so each one has to be a whole segment of the file: `plugins/*/src/` read
  // as letters matched every file of a checkout whose directory name spells `plugins` (`…-tui-plugins-configure`),
  // which failed lint on code that passes everywhere else.
  const segments = normalizedPattern.split(/[*\\/]+/u).filter(Boolean);
  const parts = normalizedFilename.split("/").filter(Boolean);
  let offset = 0;
  for (const segment of segments) {
    const next = parts.indexOf(segment, offset);
    if (next === -1) return false;
    offset = next + 1;
  }
  return true;
};

const inScope = (context, optionName, defaults) => {
  const options = context.options?.[0] ?? {};
  const filename = normalizePath(context.getFilename());
  const include = options[optionName] ?? options.paths ?? defaults;
  const exclude = options.excludePaths ?? ["/test/", "/tests/", "/fixtures/", "/generated/"];
  if (exclude.some((pattern) => pathMatches(filename, pattern))) return false;
  return include.some((pattern) => pathMatches(filename, pattern));
};

const memberName = (node) => {
  if (node.computed) return undefined;
  return node.property?.type === "Identifier" ? node.property.name : undefined;
};

const isEffectMethod = (node, method) =>
  node.callee?.type === "MemberExpression" &&
  node.callee.object?.type === "Identifier" &&
  node.callee.object.name === "Effect" &&
  memberName(node.callee) === method;

const isEffectExecution = (node) =>
  isEffectMethod(node, "runPromise") ||
  isEffectMethod(node, "runPromiseExit") ||
  isEffectMethod(node, "runSync") ||
  isEffectMethod(node, "runSyncExit");

const effectCatchMethods = new Set([
  "catch",
  "catchTag",
  "catchTags",
  "catchReason",
  "catchReasons",
]);
const effectVoidUnitMethods = new Set(["void", "unit"]);

const isEffectMemberIn = (node, names) =>
  node?.type === "MemberExpression" &&
  node.object?.type === "Identifier" &&
  node.object.name === "Effect" &&
  !node.computed &&
  node.property?.type === "Identifier" &&
  names.has(node.property.name);

const returnsOnlyEffectVoidOrUnit = (node) => {
  if (node?.type !== "ArrowFunctionExpression" && node?.type !== "FunctionExpression") return false;
  if (isEffectMemberIn(node.body, effectVoidUnitMethods)) return true;
  if (node.body?.type !== "BlockStatement" || node.body.body?.length !== 1) return false;
  const statement = node.body.body[0];
  return (
    statement?.type === "ReturnStatement" &&
    isEffectMemberIn(statement.argument, effectVoidUnitMethods)
  );
};

const effectOptionsSchema = [
  {
    type: "object",
    properties: {
      paths: { type: "array", items: { type: "string" } },
      domainPaths: { type: "array", items: { type: "string" } },
      implementationPaths: { type: "array", items: { type: "string" } },
      databasePaths: { type: "array", items: { type: "string" } },
      streamPaths: { type: "array", items: { type: "string" } },
      excludePaths: { type: "array", items: { type: "string" } },
      serviceNames: { type: "array", items: { type: "string" } },
    },
    additionalProperties: false,
  },
];

// use-named-combinators is ported from effect-traits (devinjameson/effect-traits), read at b85cebc on 2026-12-12.
// Source: https://github.com/devinjameson/effect-traits/blob/main/oxlint/effect/use-named-combinators.ts and its .md doc.
// License: upstream ships no LICENSE file (private, unpublished), so no source text is copied: the rule's documented
// pattern list is reimplemented here against this plugin's own AST helpers.
const isMemberCall = (node, object, property) =>
  node?.type === "CallExpression" &&
  node.callee?.type === "MemberExpression" &&
  !node.callee.computed &&
  node.callee.object?.type === "Identifier" &&
  node.callee.object.name === object &&
  node.callee.property?.type === "Identifier" &&
  node.callee.property.name === property;

const matchCasesOf = (node) => {
  const last = node.arguments.at(-1);
  return last?.type === "ObjectExpression" ? last : undefined;
};

const caseValueOf = (cases, name) => {
  for (const property of cases.properties) {
    if (property.type !== "Property" || property.computed) continue;
    const key =
      property.key.type === "Identifier"
        ? property.key.name
        : property.key.type === "Literal" && typeof property.key.value === "string"
          ? property.key.value
          : undefined;
    if (key === name) return property.value;
  }
  return undefined;
};

const returnedBy = (node) => {
  if (node?.type !== "ArrowFunctionExpression") return undefined;
  if (node.body.type !== "BlockStatement") return node.body;
  const only = node.body.body.length === 1 ? node.body.body[0] : undefined;
  return only?.type === "ReturnStatement" ? (only.argument ?? undefined) : undefined;
};

const isEmptyArray = (node) => node?.type === "ArrayExpression" && node.elements.length === 0;

const isSingletonArray = (node) =>
  node?.type === "ArrayExpression" &&
  node.elements.length === 1 &&
  node.elements[0]?.type !== "SpreadElement";

const nothingOf = (node) => {
  if (node?.type === "Literal" && node.value === null && node.raw === "null") return "null";
  if (node?.type === "Identifier" && node.name === "undefined") return "undefined";
  return undefined;
};

const isEffectCallNamed = (node, name) => isMemberCall(node, "Effect", name);

const isSucceed = (node) =>
  isMemberCall(node, "Effect", "succeed") || isEffectCallNamed(returnedBy(node), "succeed");

const isFromEntriesOfEntries = (node) => {
  if (!isMemberCall(node, "Object", "fromEntries")) return false;
  let inner = node.arguments[0];
  while (inner?.type === "CallExpression") {
    if (isMemberCall(inner, "Object", "entries")) return true;
    inner = inner.callee.type === "MemberExpression" ? inner.callee.object : undefined;
  }
  return false;
};

// prefer-effect-array-helpers
// Ported from effect-traits by Devin Jameson, oxlint/effect/prefer-effect-array-helpers.ts
// Source: https://github.com/devinjameson/effect-traits/blob/b85cebc/oxlint/effect/prefer-effect-array-helpers.ts
// License: none declared upstream (repo has no LICENSE and is `private` / unpublished), so this is a reimplementation of
// the rule's behavior against notrecode's own plugin shape, not a verbatim copy. Effect's `Array.isReadonlyArrayEmpty` and
// `Array.isReadonlyArrayNonEmpty` (effect 4.1 `Array.ts`) are the helpers it points at.
const isNumberLiteral = (node, value) =>
  node?.type === "Literal" && typeof node.value === "number" && node.value === value;

const lengthOperand = (node) =>
  node?.type === "MemberExpression" &&
  !node.computed &&
  node.object.type !== "Literal" &&
  node.object.type !== "TemplateLiteral" &&
  memberName(node) === "length";

// Which literal turns `length <op> n` into an emptiness test, keyed by the side the `.length` sits on.
const lengthOnTheLeft = [
  ["===", 0],
  ["==", 0],
  ["!==", 0],
  ["!=", 0],
  [">", 0],
  ["<=", 0],
  ["<", 1],
  [">=", 1],
];
const lengthOnTheRight = [
  ["===", 0],
  ["==", 0],
  ["!==", 0],
  ["!=", 0],
  ["<", 0],
  [">=", 0],
  [">", 1],
  ["<=", 1],
];

const testsEmptiness = ({ left, operator, right }) =>
  (lengthOperand(left) &&
    lengthOnTheLeft.some(([op, n]) => op === operator && isNumberLiteral(right, n))) ||
  (lengthOperand(right) &&
    lengthOnTheRight.some(([op, n]) => op === operator && isNumberLiteral(left, n)));

const plugin = {
  meta: { name: "effect-antislop" },
  rules: {
    "use-named-combinators": {
      create(context) {
        const report = (node, instead) =>
          context.report({
            node,
            message: `This rebuilds ${instead}; call it instead (use-named-combinators).`,
          });
        return {
          CallExpression(node) {
            if (isFromEntriesOfEntries(node)) {
              report(node, "a `Record` function (`Record.map`, `Record.filter`, `Record.remove`)");
              return;
            }
            const cases = matchCasesOf(node);
            if (cases === undefined) return;
            if (isMemberCall(node, "Option", "match")) {
              const onNone = returnedBy(caseValueOf(cases, "onNone"));
              const onSome = returnedBy(caseValueOf(cases, "onSome"));
              if (isEmptyArray(onNone) && isSingletonArray(onSome)) {
                report(node, "`Option.toArray` (after `Option.map` when the element is computed)");
                return;
              }
              const nothing = nothingOf(onNone);
              if (nothing !== undefined && caseValueOf(cases, "onSome") !== undefined) {
                const getter = nothing === "null" ? "Option.getOrNull" : "Option.getOrUndefined";
                report(node, `\`${getter}\` (after \`Option.map\` when the value is computed)`);
              }
              return;
            }
            if (isMemberCall(node, "Result", "match")) {
              const onFailure = returnedBy(caseValueOf(cases, "onFailure"));
              if (isEffectCallNamed(onFailure, "fail") && isSucceed(caseValueOf(cases, "onSuccess"))) {
                report(node, "`Effect.fromResult` (after `Result.mapError` when the failure is changed)");
              }
            }
          },
        };
      },
    },
    "prefer-effect-array-helpers": {
      create(context) {
        return {
          BinaryExpression(node) {
            if (!testsEmptiness(node)) return;
            context.report({
              node,
              message:
                "Test emptiness with `Array.isReadonlyArrayEmpty` or `Array.isReadonlyArrayNonEmpty`, or use `Array.match` when both cases produce a value (prefer-effect-array-helpers).",
            });
          },
        };
      },
    },
    "no-domain-effect-run": {
      meta: { schema: effectOptionsSchema },
      create(context) {
        return {
          CallExpression(node) {
            if (
              !inScope(context, "domainPaths", [
                "/domain/",
                "/domains/",
                "/ports/",
                "/use-cases/",
                "/usecases/",
              ])
            )
              return;
            if (!isEffectExecution(node)) return;
            context.report({
              node,
              message:
                "Effect domain code must preserve Effect programs; run them only at an outer application or platform boundary.",
            });
          },
        };
      },
    },
    "no-effect-context-reprovide": {
      meta: { schema: effectOptionsSchema },
      create(context) {
        return {
          CallExpression(node) {
            if (!inScope(context, "implementationPaths", ["/src/"])) return;
            if (!isEffectMethod(node, "context") && !isEffectMethod(node, "provideContext")) return;
            context.report({
              node,
              message:
                "Do not capture and re-provide Effect context inside implementation code; provide platform context only at the outer boundary.",
            });
          },
        };
      },
    },
    "no-catch-if-tagged-error": {
      meta: { schema: effectOptionsSchema },
      create(context) {
        return {
          CallExpression(node) {
            if (!inScope(context, "implementationPaths", ["/src/"])) return;
            if (!isEffectMethod(node, "catchIf")) return;
            const predicate = node.arguments[0];
            if (
              predicate === undefined ||
              !context.sourceCode.getText(predicate).includes("instanceof")
            )
              return;
            context.report({
              node,
              message:
                "Handle tagged Effect errors with Effect.catch or Effect.catchTag; use catchIf only for genuinely predicate-based recovery.",
            });
          },
        };
      },
    },
    "no-silent-error-swallow": {
      meta: { schema: effectOptionsSchema },
      create(context) {
        return {
          CallExpression(node) {
            if (!inScope(context, "implementationPaths", ["/src/"])) return;
            if (!isEffectMemberIn(node.callee, effectCatchMethods)) return;
            for (const argument of node.arguments ?? []) {
              if (returnsOnlyEffectVoidOrUnit(argument)) {
                context.report({
                  node,
                  message:
                    "Do not silently swallow Effect errors with Effect.void or Effect.unit; recover meaningfully, transform the error, or add a narrow justified disable.",
                });
              }
              if (argument?.type !== "ObjectExpression") continue;
              for (const property of argument.properties ?? []) {
                if (property.type === "Property" && returnsOnlyEffectVoidOrUnit(property.value)) {
                  context.report({
                    node,
                    message:
                      "Do not silently swallow Effect errors with Effect.void or Effect.unit; recover meaningfully, transform the error, or add a narrow justified disable.",
                  });
                }
              }
            }
          },
        };
      },
    },
    "no-service-flat-map-facade": {
      meta: { schema: effectOptionsSchema },
      create(context) {
        return {
          CallExpression(node) {
            if (!inScope(context, "implementationPaths", ["/src/"])) return;
            if (!isEffectMethod(node, "flatMap")) return;
            const service = node.arguments[0];
            if (service?.type !== "Identifier") return;
            const options = context.options?.[0] ?? {};
            const serviceNames = options.serviceNames ?? [];
            const matchesConfiguredName = serviceNames.includes(service.name);
            if (
              !matchesConfiguredName &&
              !/(?:Database|Reader|Writer|Store|Repository|Service)$/u.test(service.name)
            )
              return;
            context.report({
              node,
              message:
                "Yield Effect services once and call their implementation methods; do not build static operation facades with Effect.flatMap(ServiceKey, ...).",
            });
          },
        };
      },
    },
    "no-fallible-database-promise": {
      meta: { schema: effectOptionsSchema },
      create(context) {
        return {
          CallExpression(node) {
            if (
              !inScope(context, "databasePaths", [
                "/db/",
                "/database/",
                "/repositories/",
                "/repository/",
              ])
            )
              return;
            if (!isEffectMethod(node, "promise")) return;
            context.report({
              node,
              message:
                "Preserve fallible database failures with Effect.tryPromise or another tagged boundary; do not erase them with Effect.promise.",
            });
          },
        };
      },
    },
    "no-untyped-readable-stream-error": {
      meta: { schema: effectOptionsSchema },
      create(context) {
        return {
          CallExpression(node) {
            if (!inScope(context, "streamPaths", ["/src/"])) return;
            if (node.callee?.type !== "MemberExpression") return;
            if (node.callee.object?.type !== "Identifier" || node.callee.object.name !== "Stream")
              return;
            if (memberName(node.callee) !== "fromReadableStream") return;
            const source = context.sourceCode.getText(node);
            if (!/fromReadableStream\s*\(\s*\{/su.test(source)) return;
            if (!/onError\s*:\s*(?:\(\s*)?([A-Za-z_$][\w$]*)(?:\s*\))?\s*=>\s*\1\b/su.test(source))
              return;
            context.report({
              node,
              message:
                "Map Stream.fromReadableStream onError causes into a tagged domain error; do not leak raw unknown failures.",
            });
          },
        };
      },
    },
    "no-sequential-effect-yield-in-loop": {
      meta: { schema: effectOptionsSchema },
      create(context) {
        const loopVariable = (left) => {
          if (left?.type === "Identifier") return left.name;
          if (left?.type === "VariableDeclaration") {
            const declaration = left.declarations?.[0];
            if (declaration?.id?.type === "Identifier") return declaration.id.name;
          }
          return undefined;
        };

        return {
          ForOfStatement(node) {
            if (
              !inScope(context, "domainPaths", [
                "/domain/",
                "/domains/",
                "/ports/",
                "/use-cases/",
                "/usecases/",
              ])
            )
              return;
            const body = context.sourceCode.getText(node.body);
            if (!/\byield\s*\*/u.test(body)) return;

            const yieldedBindings = new Set();
            for (const match of body.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*yield\s*/gu)) {
              yieldedBindings.add(match[1]);
            }
            const loopVar = loopVariable(node.left);
            if (loopVar !== undefined) yieldedBindings.add(loopVar);
            if (yieldedBindings.size === 0) return;

            const referenced = [...yieldedBindings].map((name) => `\\b${name}\\b`).join("|");
            const accumulatesResult = new RegExp(
              `\\.(?:push|set|add|unshift|append)\\([^)]*?(?:${referenced})`,
            ).test(body);
            if (!accumulatesResult) return;

            context.report({
              node,
              message:
                "Independent Effect work inside a loop should be batched with Effect.forEach or Effect.all; add a narrow disable comment when ordering or transaction semantics require sequential execution.",
            });
          },
        };
      },
    },
  },
};

export default plugin;
