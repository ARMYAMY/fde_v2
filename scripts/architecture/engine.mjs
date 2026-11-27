import fs from "node:fs";
import path from "node:path";
import { builtinModules } from "node:module";
import { createHash } from "node:crypto";
import ts from "typescript";

const extensions = /\.(?:[cm]?[jt]sx?)$/i;
const testPath = /(?:^|\/)(?:tests|__tests__|smoke)\/|\.(?:test|spec|real\.test)\.[cm]?[jt]sx?$/;
const builtins = new Set(builtinModules.map(name => name.replace(/^node:/, "")));
const slash = value => value.split(path.sep).join("/");
const digest = value => createHash("sha256").update(value).digest("hex");
const under = (file, prefix) => file === prefix.replace(/\/$/, "") || file.startsWith(prefix.endsWith("/") ? prefix : prefix + "/");

export function violationKey(item) {
  return JSON.stringify([item.rule, item.source, item.target, item.kind]);
}

function enumerate(root, roots) {
  const found = [];
  function visit(relative) {
    const absolute = path.resolve(root, relative);
    if (!fs.existsSync(absolute)) return;
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink()) throw new Error(`Architecture source must not be a link: ${relative}`);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(absolute).sort()) {
        if (["node_modules", ".git", ".local", "dist"].includes(name)) continue;
        visit(slash(path.join(relative, name)));
      }
    } else if (extensions.test(relative) && !relative.endsWith(".d.ts") && !testPath.test(relative)) {
      if (stat.size > 8 * 1024 * 1024) throw new Error(`Architecture source exceeds limit: ${relative}`);
      found.push(relative);
      if (found.length > 10000) throw new Error("Architecture source file limit exceeded");
    }
  }
  for (const source of roots) visit(source);
  return [...new Set(found)].sort();
}

function compilerOptions(root, filename) {
  const config = path.join(root, filename.startsWith("src/") ? "tsconfig.app.json" : "tsconfig.server.json");
  if (!fs.existsSync(config)) return { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, baseUrl: root };
  const read = ts.readConfigFile(config, ts.sys.readFile);
  if (read.error) throw new Error(`Cannot read architecture resolution config: ${path.basename(config)}`);
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, root);
  // Empty fixture projects are valid; resolution options must still parse.
  const errors = parsed.errors.filter(error => error.code !== 18003);
  if (errors.length) throw new Error(`Invalid architecture resolution config: ${errors.map(e => e.code).join(",")}`);
  return parsed.options;
}

function importTypeOnly(clause, options) {
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  if (clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) return false;
  return !options.verbatimModuleSyntax && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every(item => item.isTypeOnly);
}

export function analyzeProject({ root, rules }) {
  root = path.resolve(root);
  const files = enumerate(root, rules.sourceRoots);
  const fileSet = new Set(files), edges = [], reviews = [];
  const optionsCache = new Map(), resolutionCaches = new Map();
  function optionsFor(source) {
    const configKind = source.startsWith("src/") ? "browser" : "server";
    if (!optionsCache.has(configKind)) {
      const loaded = compilerOptions(root, source);
      optionsCache.set(configKind, loaded);
      resolutionCaches.set(configKind, ts.createModuleResolutionCache(root, file => file, loaded));
    }
    return { options: optionsCache.get(configKind), cache: resolutionCaches.get(configKind) };
  }
  function resolve(source, specifier) {
    if (specifier.startsWith("node:") || builtins.has(specifier)) return { target: "node:" + specifier.replace(/^node:/, ""), external: true, builtin: true };
    const { options, cache } = optionsFor(source);
    const resolution = ts.resolveModuleName(specifier, path.join(root, source), options, ts.sys, cache).resolvedModule;
    if (resolution && !resolution.isExternalLibraryImport) {
      const relative = slash(path.relative(root, resolution.resolvedFileName));
      if (relative.startsWith("../") || path.isAbsolute(relative)) return { target: "outside-project", escaped: true };
      return { target: relative, external: false };
    }
    if (/\.(?:css|svg|png|jpe?g|webp|woff2?)(?:\?.*)?$/.test(specifier)) {
      const plain = specifier.split("?")[0];
      const candidates = plain.startsWith(".") ? [path.resolve(root, path.dirname(source), plain)] : [];
      for (const [alias, destinations] of Object.entries(options.paths ?? {})) {
        const [prefix, suffix = ""] = alias.split("*");
        if (!plain.startsWith(prefix) || !plain.endsWith(suffix)) continue;
        const token = plain.slice(prefix.length, suffix ? -suffix.length : undefined);
        for (const destination of destinations) candidates.push(path.resolve(options.baseUrl ?? root, destination.replace("*", token)));
      }
      const asset = candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
      if (asset) {
        const relative = slash(path.relative(root, asset));
        if (relative.startsWith("../")) return { target: "outside-project", escaped: true };
        return { target: relative, external: false, asset: true };
      }
    }
    // Explicit local aliases and relatives may never silently become externals.
    const aliases = Object.keys(options.paths ?? {}).map(value => value.split("*")[0]);
    if (specifier.startsWith(".") || aliases.some(alias => specifier.startsWith(alias))) return { target: "unresolved:" + specifier, unresolved: true };
    return { target: specifier, external: true };
  }
  for (const source of files) {
    const content = fs.readFileSync(path.join(root, source), "utf8");
    const { options } = optionsFor(source);
    const ast = ts.createSourceFile(source, content, ts.ScriptTarget.Latest, true);
    if (ast.parseDiagnostics.length) throw new Error(`Architecture parser refused ${source}: ${ast.parseDiagnostics.map(d => d.code).join(",")}`);
    function add(specifier, kind, node) {
      const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
      if (!specifier || !ts.isStringLiteralLike(specifier)) {
        reviews.push({ rule: "computed-module-review", source, target: digest(node.getText(ast)), kind, line, reason: "Non-literal module expression requires review; expression text is not logged" });
        return;
      }
      edges.push({ source, ...resolve(source, specifier.text), kind, line, specifier: specifier.text });
    }
    function visit(node) {
      if (ts.isImportDeclaration(node)) add(node.moduleSpecifier, importTypeOnly(node.importClause, options) ? "type" : "runtime", node);
      else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
        const named = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : [];
        add(node.moduleSpecifier, node.isTypeOnly || (!options.verbatimModuleSyntax && named.length > 0 && named.every(item => item.isTypeOnly)) ? "type" : "runtime", node);
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression, node.isTypeOnly ? "type" : "runtime", node);
      else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal, "type", node);
      else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) add(node.arguments[0], "runtime", node);
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }

  const violations = new Map();
  function report(rule, edge, reason, extra = {}) {
    const item = { rule, source: edge.source, target: edge.target, kind: edge.kind, line: edge.line, reason, ...extra };
    violations.set(violationKey(item), item);
  }
  const externalData = spec => rules.dataPackages.some(name => spec === name || spec.startsWith(name + "/"));
  const serverTarget = edge => !edge.external && rules.serverRoots.some(prefix => under(edge.target, prefix));
  const dataTarget = edge => !edge.external && rules.dataRoots.some(prefix => under(edge.target, prefix));
  const isInterface = file => rules.interfaceRoots.some(prefix => under(file, prefix)) || rules.interfaceFiles.includes(file);
  const isDomain = file => under(file, "domain/");
  const isBrowser = file => under(file, "src/");
  for (const edge of edges) {
    if (edge.unresolved || edge.escaped) report("unresolved-local-module", edge, "Local module could not be resolved within project boundary");
    if (!edge.external && !edge.unresolved && !edge.escaped && !edge.asset && extensions.test(edge.target) && !/\.d\.[cm]?ts$/.test(edge.target) && !fileSet.has(edge.target)) report("unsupported-source-import", edge, "Product imports an executable local source outside the analyzed roots or excluded as test/smoke; review its ownership before allowing it");
    if (isDomain(edge.source) && (edge.builtin || edge.asset || externalData(edge.target) || (!edge.external && rules.domainForbiddenRoots.some(prefix => under(edge.target, prefix))))) report("domain-boundary", edge, "Pure business rules must not depend on runtime, persistence or presentation implementations");
    if (isBrowser(edge.source) && edge.kind === "runtime" && (edge.builtin || externalData(edge.target) || serverTarget(edge))) report("browser-server-runtime", edge, "Browser runtime must not load server or database modules");
    if (isInterface(edge.source) && (dataTarget(edge) || externalData(edge.target))) report("interface-data-access", edge, "Interface delegates data operations to application use cases; legacy direct dependencies are explicit exceptions");
  }

  const runtimeEdges = edges.filter(edge => edge.kind === "runtime");
  const adjacency = new Map(files.map(file => [file, []]));
  for (const edge of runtimeEdges) adjacency.get(edge.source)?.push(edge);
  const reachable = new Set();
  for (const entry of rules.browserEntries) if (!fileSet.has(entry)) throw new Error(`Declared browser entry is missing: ${entry}`);
  const queue = rules.browserEntries.filter(file => fileSet.has(file));
  while (queue.length) {
    const file = queue.shift();
    if (reachable.has(file)) continue;
    reachable.add(file);
    for (const edge of adjacency.get(file) ?? []) {
      if (edge.builtin || externalData(edge.target) || serverTarget(edge)) report("browser-runtime-closure", edge, "Forbidden dependency is reachable from a browser entry");
      if (fileSet.has(edge.target)) queue.push(edge.target);
    }
  }
  const serverReachable = new Set();
  for (const entry of rules.serverEntries) if (!fileSet.has(entry)) throw new Error(`Declared server entry is missing: ${entry}`);
  const serverQueue = [...rules.serverEntries];
  while (serverQueue.length) {
    const file = serverQueue.shift();
    if (serverReachable.has(file)) continue;
    serverReachable.add(file);
    for (const edge of adjacency.get(file) ?? []) if (fileSet.has(edge.target)) serverQueue.push(edge.target);
  }

  function moduleOf(file) {
    const matches = rules.modules.filter(module => module.prefixes.some(prefix => file.startsWith(prefix)) || (module.files ?? []).includes(file));
    if (matches.length > 1) throw new Error(`Ambiguous architecture module ownership: ${file}`);
    return matches[0]?.id;
  }
  const cross = runtimeEdges.flatMap(edge => {
    const from = moduleOf(edge.source), to = edge.external ? null : moduleOf(edge.target);
    return from && to && from !== to ? [{ ...edge, from, to }] : [];
  });
  // Edge-level cycle detection prevents replacing one old cycle edge with a new one.
  // Browser and server are different runtimes; merging their graphs invents cycles.
  for (const context of ["browser", "server"]) {
    const contextual = cross.filter(edge => (context === "browser" ? reachable : serverReachable).has(edge.source));
    const moduleAdj = new Map(rules.modules.map(module => [module.id, new Set()]));
    for (const edge of contextual) moduleAdj.get(edge.from).add(edge.to);
    function canReach(from, to, seen = new Set()) {
      if (from === to) return true;
      if (seen.has(from)) return false;
      seen.add(from);
      return [...(moduleAdj.get(from) ?? [])].some(next => canReach(next, to, seen));
    }
    for (const edge of contextual) if (canReach(edge.to, edge.from)) report("module-runtime-cycle", edge, "Runtime edge participates in a declared business-module cycle", { fromModule: edge.from, toModule: edge.to, runtimeContext: context });
  }

  // Domain/contract cycles are rejected at file level, including type-only cycles.
  const pureEdges = edges.filter(edge => !edge.external && (under(edge.source, "domain/") || under(edge.source, "contracts/")) && (under(edge.target, "domain/") || under(edge.target, "contracts/")));
  const pureAdj = new Map();
  for (const edge of pureEdges) { if (!pureAdj.has(edge.source)) pureAdj.set(edge.source, new Set()); pureAdj.get(edge.source).add(edge.target); }
  function fileReach(from, to, seen = new Set()) {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return [...(pureAdj.get(from) ?? [])].some(next => fileReach(next, to, seen));
  }
  for (const edge of pureEdges) if (fileReach(edge.target, edge.source)) report("pure-contract-cycle", edge, "Pure business rules and shared contracts must not form a file dependency cycle");

  for (const review of reviews) violations.set(violationKey(review), review);
  const allTypeEdges = edges.filter(edge => edge.kind === "type" && isBrowser(edge.source) && serverTarget(edge));
  for (const edge of allTypeEdges) {
    const allowed = rules.typeExceptions.some(item => item.source === edge.source && item.target === edge.target);
    if (!allowed) report("browser-server-type-boundary", edge, "Server type dependency must be an explicitly reviewed public type boundary");
  }
  return {
    schemaVersion: 1, tool: { typescript: ts.version, node: process.versions.node },
    sourceFiles: files.length, internalEdges: edges.filter(edge => !edge.external).length,
    runtimeEdges: runtimeEdges.length, typeEdges: edges.length - runtimeEdges.length,
    browserReachableFiles: reachable.size, serverReachableFiles: serverReachable.size,
    violations: [...violations.values()].sort((a, b) => violationKey(a).localeCompare(violationKey(b))),
    dynamicReviews: reviews, typeExceptionsObserved: allTypeEdges.filter(edge => rules.typeExceptions.some(item => item.source === edge.source && item.target === edge.target)),
    limitations: ["No application modules are executed", "Computed modules require explicit review", "External package conditional exports and indirect business side effects require build/test/review", "Standalone test/smoke files are excluded; product imports of excluded executable sources are rejected", "Domain enforcement covers imports, not full semantic purity or ambient process/fetch usage"],
  };
}

export function compareBaseline(analysis, baseline, rules) {
  if (baseline.schemaVersion !== 1 || baseline.rulesVersion !== rules.version) throw new Error("Architecture baseline/rule version mismatch");
  if (baseline.rulesSha256 !== digest(JSON.stringify(rules))) throw new Error("Architecture rules changed: explicitly review the rules and baseline together");
  if (!/^[a-f0-9]{40}$/.test(baseline.sourceCommit ?? "")) throw new Error("Architecture baseline must identify an exact source commit");
  const known = new Map();
  for (const item of baseline.exceptions) {
    if (!["rule", "source", "target", "kind", "reason", "owner", "issue", "removeWhen", "reviewStatus"].every(field => typeof item[field] === "string" && item[field].length > 0)) throw new Error("Incomplete architecture exception metadata");
    const key = violationKey(item);
    if (known.has(key)) throw new Error("Duplicate architecture exception");
    known.set(key, item);
  }
  const actual = new Set(analysis.violations.map(violationKey));
  const added = analysis.violations.filter(item => !known.has(violationKey(item)));
  const resolved = baseline.exceptions.filter(item => !actual.has(violationKey(item)));
  return { status: added.length || resolved.length ? "failed" : "passed-with-explicit-baseline", added, matched: analysis.violations.length - added.length, resolved, baselineCommit: baseline.sourceCommit };
}
