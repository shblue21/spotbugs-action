import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

export type SourceLine = {
  primary?: string;
  sourcepath?: string;
  start?: string;
  classname?: string;
};
export type Location = { file: string; line: number } | string;

function inside(root: string, file: string) {
  const rel = path.relative(root, file);
  return (
    rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel)
  );
}

export function checked(root: string, file: string) {
  const real = realpathSync(file);
  if (!inside(root, real) || !statSync(real).isFile())
    throw Error("Expected a file inside the workspace: " + file);
  return real;
}

type Project = { SrcDir?: string[]; Jar?: string[] };

// A Gradle report may list one Jar per class. Use the original output directory
// to distinguish a shared source root from the module's own src/main/java.
function originalModules(jars: string[]) {
  const modules = new Set<string>();
  for (const jar of jars) {
    if (typeof jar !== "string" || !path.win32.isAbsolute(jar)) continue;
    const match = jar
      .replaceAll("\\", "/")
      .match(/^(.*)\/(?:build\/classes|target\/(?:test-)?classes)(?:\/|$)/);
    if (match) modules.add(match[1]);
  }
  return [...modules];
}

function sourceRoots(root: string, report: string, project: Project) {
  const relative = path.relative(root, report).split(path.sep).join("/");
  const module = relative.match(
    /^(.*\/)?(?:target\/|build\/reports\/spotbugs\/)/,
  );
  const base = module ? path.resolve(root, module[1] || ".") : undefined;
  const declared = new Set<string>();
  const relocated = new Set<string>();
  const dirs = project.SrcDir ?? [];
  let origins: string[] | undefined;
  for (const dir of dirs) {
    if (typeof dir !== "string" || !dir.trim()) continue;
    const normalized = dir.replaceAll("\\", "/");
    const absolute = path.resolve(base || root, normalized);
    const foreignDrive =
      !path.isAbsolute(normalized) && path.win32.isAbsolute(normalized);
    if (!foreignDrive && inside(root, absolute)) {
      // Shared source sets can live outside the module that produced the report.
      declared.add(absolute);
      continue;
    }
    if (!base || !path.win32.isAbsolute(normalized)) continue;
    if (
      !/\/src\/(?:main|test)\/(?:java|kotlin|scala|groovy)\/?$/.test(normalized)
    )
      continue;
    // A source suffix alone cannot distinguish shared and module-local files.
    origins ??= originalModules(project.Jar ?? []);
    if (origins.length !== 1) continue;
    const local = path.resolve(
      base,
      path.posix.relative(origins[0], normalized),
    );
    if (inside(root, local)) relocated.add(local);
  }
  if (!dirs.length && base) {
    const sets = relative.endsWith("/main.xml")
      ? ["main"]
      : relative.endsWith("/test.xml")
        ? ["test"]
        : ["main", "test"];
    for (const set of sets)
      for (const lang of ["java", "kotlin", "scala", "groovy"])
        relocated.add(path.join(base, "src", set, lang));
  }
  return [declared, relocated];
}

function lineCount(file: string) {
  const text = readFileSync(file, "utf8");
  const breaks = text.match(/\r\n?|\n/g)?.length ?? 0;
  return breaks + (text && !/[\r\n]$/.test(text) ? 1 : 0);
}

export function sourceLookup(root: string, report: string, project: Project) {
  const groups = sourceRoots(root, report, project);
  const cache = new Map<string, string[]>();
  const lengths = new Map<string, number>();
  function candidates(source: string) {
    for (const dirs of groups) {
      const hits = new Set<string>();
      for (const dir of dirs) {
        const file = path.resolve(dir, source);
        if (
          !inside(dir, file) ||
          !statSync(file, { throwIfNoEntry: false })?.isFile()
        )
          continue;
        const real = realpathSync(file);
        if (inside(root, real) && inside(realpathSync(dir), real))
          hits.add(real);
      }
      if (hits.size) return [...hits];
    }
    return [];
  }
  return (lines: SourceLine[]): Location => {
    const primary = lines.filter((l) => l.primary === "true");
    const selected =
      lines.length === 1
        ? lines[0]
        : primary.length === 1
          ? primary[0]
          : undefined;
    if (!selected?.sourcepath) return "No unique source location";
    const line = Number(selected.start);
    if (!Number.isSafeInteger(line) || line < 1) return "No line number";
    const source = selected.sourcepath.replaceAll("\\", "/");
    const files = cache.get(source) ?? candidates(source);
    cache.set(source, files);
    if (files.length !== 1)
      return files.length ? "Ambiguous source" : "Source not found";
    const file = files[0];
    const length = lengths.get(file) ?? lineCount(file);
    lengths.set(file, length);
    if (line > length) return "Line outside source file";
    return { file: path.relative(root, file).split(path.sep).join("/"), line };
  };
}
