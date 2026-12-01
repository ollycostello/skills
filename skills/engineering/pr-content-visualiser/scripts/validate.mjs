#!/usr/bin/env node
// Checks the agent's review.json against the plugin's schema before anything is
// drawn from it, and refuses an agent-chosen visual without a `because` (R28).
// The schema uses a small part of JSON Schema, so this checks that part itself
// rather than pulling in a library.
//
//   node validate.mjs --review review.json [--schema review.schema.json]
//
// Prints one problem per line and exits 1 when there are any.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), "..", "schema", "review.schema.json");

const typeOf = (value) => (value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value);
const matchesType = (value, type) => [].concat(type).some((t) => t === typeOf(value) || (t === "number" && typeof value === "number"));

export function validate(value, schema) {
  const problems = [];
  const resolve = (ref) => ref.replace(/^#\//, "").split("/").reduce((node, key) => node[key], schema);
  const check = (node, rule, at) => {
    if (rule.$ref) return check(node, resolve(rule.$ref), at);
    for (const part of rule.allOf || []) check(node, part, at);
    if (rule.type && !matchesType(node, rule.type)) return problems.push(`${at}: should be ${[].concat(rule.type).join(" or ")}, not ${typeOf(node)}`);
    if (rule.enum && !rule.enum.includes(node)) problems.push(`${at}: should be one of ${rule.enum.map((e) => JSON.stringify(e)).join(", ")}`);
    if (typeof node === "string") {
      if (rule.minLength != null && node.length < rule.minLength) problems.push(`${at}: is shorter than ${rule.minLength} characters`);
      if (rule.maxLength != null && node.length > rule.maxLength) problems.push(`${at}: is longer than ${rule.maxLength} characters`);
      if (rule.pattern && !new RegExp(rule.pattern, "u").test(node)) problems.push(`${at}: does not match ${rule.pattern}`);
    }
    if (Array.isArray(node)) {
      if (rule.minItems != null && node.length < rule.minItems) problems.push(`${at}: has fewer than ${rule.minItems} items`);
      if (rule.maxItems != null && node.length > rule.maxItems) problems.push(`${at}: has more than ${rule.maxItems} items`);
      if (rule.items) node.forEach((item, i) => check(item, rule.items, `${at}[${i}]`));
    }
    if (typeOf(node) === "object") {
      const keys = Object.keys(node);
      if (rule.maxProperties != null && keys.length > rule.maxProperties) problems.push(`${at}: has more than ${rule.maxProperties} entries`);
      for (const key of rule.required || []) if (!(key in node)) problems.push(`${at}: is missing ${key}`);
      for (const key of keys) {
        if (rule.properties?.[key]) check(node[key], rule.properties[key], `${at}.${key}`);
        else if (rule.additionalProperties === false) problems.push(`${at}: has unknown field ${key}`);
        else if (typeof rule.additionalProperties === "object") check(node[key], rule.additionalProperties, `${at}.${key}`);
      }
    }
  };
  check(value, schema, "review");
  // R28: the schema already requires `because`, but an empty one says nothing.
  for (const [name, visual] of Object.entries(value?.visuals || {})) {
    if (!String(visual?.because ?? "").trim()) problems.push(`review.visuals.${name}: has no because`);
  }
  // Areas are the agent's own, so every part and step must name one it declared.
  const areas = new Set((value?.areas || []).map((a) => a.id));
  const named = (list, at) => (list || []).forEach((item, i) => {
    if (item?.area != null && !areas.has(item.area)) problems.push(`${at}[${i}].area: "${item.area}" is not one of review.areas`);
  });
  named(value?.changeMap?.parts, "review.changeMap.parts");
  const v = value?.visuals || {};
  named(v.shapeBeforeAfter?.before?.parts, "review.visuals.shapeBeforeAfter.before.parts");
  named(v.shapeBeforeAfter?.after?.parts, "review.visuals.shapeBeforeAfter.after.parts");
  named(v.stepsByArea?.steps, "review.visuals.stepsByArea.steps");
  // The example walks the same steps, one line each.
  const ex = v.stepsByArea?.example;
  if (ex && Array.isArray(ex.steps) && ex.steps.length !== (v.stepsByArea.steps || []).length)
    problems.push(`review.visuals.stepsByArea.example.steps: has ${ex.steps.length} lines for ${(v.stepsByArea.steps || []).length} steps`);
  // The trail is read as plain sentences; code names live in the diagrams.
  // Each step grows from what was wanted or from an earlier step, and the
  // chain starts with the main task.
  const steps = Array.isArray(value?.trail?.steps) ? value.trail.steps : [];
  steps.forEach((s, i) => {
    const at = `review.trail.steps[${i}]`;
    for (const key of ["because", "did"]) if (/`/.test(s?.[key] ?? "")) problems.push(`${at}.${key}: names code; say it in plain words`);
    if (Number.isInteger(s?.follows) && s.follows > i) problems.push(`${at}.follows: ${s.follows} is not an earlier step`);
  });
  if (steps.length && (steps[0]?.role !== "main" || steps[0]?.follows !== 0)) problems.push("review.trail.steps[0]: should be the main task, following 0");
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = Object.fromEntries(
    process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith("--") ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), []),
  );
  let review;
  try { review = JSON.parse(readFileSync(args.review, "utf8")); }
  catch (error) { console.log(`review.json is not JSON: ${error.message}`); process.exit(1); }
  const problems = validate(review, JSON.parse(readFileSync(args.schema || SCHEMA, "utf8")));
  for (const problem of problems) console.log(problem);
  process.exit(problems.length ? 1 : 0);
}
