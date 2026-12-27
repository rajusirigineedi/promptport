import { isObject } from "./fields.ts";

// A bounded check of common JSON Schema constraints. Never compile regular
// expressions or follow references supplied by an HTTP client. The application
// still owns full validation and permission checks before acting on a proposal.
export function validArguments(args: unknown, schema: unknown) {
  let remaining = 20_000;
  function valid(value: unknown, s: unknown, depth: number): boolean {
    if (--remaining < 0 || depth > 32 || s === false) return false;
    if (s !== true && !isObject(s)) return false;
    const rule = s === true ? {} : s;
    const matches = (option: unknown) => valid(value, option, depth + 1);
    if (rule.type != null) {
      const types = Array.isArray(rule.type) ? rule.type : [rule.type];
      const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
      if (!types.includes(actual) && !(types.includes("integer") && Number.isSafeInteger(value)))
        return false;
    }
    if (rule.enum != null && (!Array.isArray(rule.enum) || !rule.enum.includes(value)))
      return false;
    if (Object.hasOwn(rule, "const") && rule.const !== value) return false;
    if (rule.anyOf != null && (!Array.isArray(rule.anyOf) || !rule.anyOf.some(matches)))
      return false;
    if (
      rule.oneOf != null &&
      (!Array.isArray(rule.oneOf) || rule.oneOf.filter(matches).length !== 1)
    )
      return false;
    if (rule.allOf != null && (!Array.isArray(rule.allOf) || !rule.allOf.every(matches)))
      return false;
    if (typeof value === "number") {
      return (
        Number.isFinite(value) &&
        !(typeof rule.minimum === "number" && value < rule.minimum) &&
        !(typeof rule.maximum === "number" && value > rule.maximum)
      );
    }
    if (typeof value === "string") {
      return (
        !(typeof rule.minLength === "number" && value.length < rule.minLength) &&
        !(typeof rule.maxLength === "number" && value.length > rule.maxLength)
      );
    }
    if (Array.isArray(value)) {
      return (
        !(typeof rule.minItems === "number" && value.length < rule.minItems) &&
        !(typeof rule.maxItems === "number" && value.length > rule.maxItems) &&
        value.every((item) => valid(item, rule.items ?? true, depth + 1))
      );
    }
    if (isObject(value)) {
      if (
        rule.required != null &&
        (!Array.isArray(rule.required) ||
          rule.required.some((key) => typeof key !== "string" || !Object.hasOwn(value, key)))
      )
        return false;
      for (const [key, item] of Object.entries(value)) {
        if (["__proto__", "prototype", "constructor"].includes(key)) return false;
        const prop =
          isObject(rule.properties) && Object.hasOwn(rule.properties, key)
            ? rule.properties[key]
            : (rule.additionalProperties ?? true);
        if (!valid(item, prop, depth + 1)) return false;
      }
    }
    return true;
  }
  return valid(args, schema, 0) && remaining >= 0;
}
