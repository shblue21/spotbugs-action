import { readFileSync } from "node:fs";
import {
  checked,
  sourceLookup,
  type SourceLine,
  type Location,
} from "./source.js";
import { XMLParser, XMLValidator } from "fast-xml-parser";

export type Finding = {
  type: string;
  priority: number;
  message: string;
  owner: string;
  location: Location;
};
export type Report = {
  findings: Finding[];
  errors: number;
  missing: number;
  countMismatch: boolean;
};
type Bug = {
  type: string;
  priority: string;
  last?: string;
  SourceLine?: SourceLine[];
  LongMessage?: string;
  ShortMessage?: string;
  Class?: SourceLine[];
};
const repeated = new Set([
  "BugInstance",
  "SourceLine",
  "Jar",
  "SrcDir",
  "Class",
  "MissingClass",
  "Error",
]);
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  parseTagValue: false,
  trimValues: true,
  isArray: (key) => repeated.has(key),
});

function count(value: unknown, items: unknown[] = []) {
  const n = Number(value ?? 0);
  if (!Number.isSafeInteger(n) || n < 0)
    throw Error("Invalid diagnostic count");
  return Math.max(n, items.length);
}

export function readReport(root: string, file: string): Report {
  const data = readFileSync(checked(root, file));
  const encoding =
    data
      .toString("ascii", 0, 140)
      .match(/^<\?xml[^>]*encoding=["']([^"']+)/i)?.[1] || "utf-8";
  const xml = new TextDecoder(encoding, { fatal: true }).decode(data);
  if (
    /<html\b/i.test(xml.slice(0, 512)) &&
    !xml.slice(0, 512).includes("<BugCollection")
  )
    throw Error(
      "Expected SpotBugs XML, received HTML. Enable the XML report in your build.",
    );
  if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true)
    throw Error("Invalid XML (DOCTYPE not supported)");
  const doc = parser.parse(xml);
  const collection = doc.BugCollection;
  if (
    !collection ||
    typeof collection !== "object" ||
    Array.isArray(collection) ||
    Object.keys(doc).some((k) => k !== "BugCollection" && k !== "?xml")
  )
    throw Error("Expected SpotBugs XML with BugCollection root");
  // The Maven site report uses file/BugInstance and textual priorities.
  if (collection.file !== undefined || collection.Error !== undefined)
    throw Error(
      "Maven site report detected. Use the native SpotBugs XML report (spotbugsXml.xml).",
    );
  const locate = sourceLookup(root, file, collection.Project ?? {});
  const bugs: Bug[] = collection.BugInstance ?? [];
  const findings: Finding[] = bugs
    .filter((b) => {
      // A last version of 0 also marks a resolved finding.
      if (b.last === undefined) return true;
      if (!/^\d+$/.test(b.last))
        throw Error("Invalid BugInstance last version");
      return false;
    })
    .map((b) => {
      const priority = Number(b.priority);
      if (
        typeof b.type !== "string" ||
        !b.type ||
        !Number.isInteger(priority) ||
        priority < 1 ||
        priority > 5
      )
        throw Error("Invalid BugInstance type or priority");
      const classes = b.Class ?? [];
      return {
        type: b.type,
        priority,
        message: b.LongMessage || b.ShortMessage || b.type,
        owner:
          (classes.find((c) => c.primary === "true") || classes[0])
            ?.classname ||
          b.SourceLine?.[0]?.classname ||
          "",
        location: locate(b.SourceLine ?? []),
      };
    });
  const reported = collection.FindBugsSummary?.total_bugs;
  if (Number(reported) > 0 && !bugs.length)
    throw Error(
      "Report declares findings but contains no BugInstance elements",
    );
  const errors = collection.Errors;
  return {
    findings,
    countMismatch:
      reported !== undefined && Number(reported) !== findings.length,
    errors: count(errors?.errors, errors?.Error),
    missing: count(errors?.missingClasses, errors?.MissingClass),
  };
}
