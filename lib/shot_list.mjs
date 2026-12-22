export const STEP_TYPES = [
  "goto",
  "click",
  "fill",
  "select",
  "scrollTo",
  "wait",
  "highlight",
  "waitForLoad",
  "waitFor",
  "waitForHidden",
  "press",
  "hover",
];

export const DEFAULT_CLIP_PAUSE_MS = 1500;
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export class ShotListError extends Error {}

const sizes = {
  desktop: [1600, 1000],
  laptop: [1280, 800],
  tablet: [768, 1024],
  mobile: [390, 844],
};

function viewport(value, field) {
  if (typeof value === "string" && Object.hasOwn(sizes, value)) {
    const [width, height] = sizes[value];
    return { width, height };
  }
  const { width, height } = value ?? {};
  if ([width, height].every(n => Number.isSafeInteger(n) && n > 0)) return { width, height };
  throw new ShotListError(`${field} must be desktop, laptop, tablet, mobile or positive integer width and height.`);
}

export function parseShotList(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ShotListError("Expected a shot list object.");
  }
  const size = viewport(input.viewport ?? "desktop", "viewport");
  for (const key of ["shots", "clips", "signIn"]) {
    if (input[key] !== undefined && !Array.isArray(input[key])) {
      throw new ShotListError(`${key} must be an array.`);
    }
    if (input[key]?.some(item => !item || typeof item !== "object" || Array.isArray(item))) {
      throw new ShotListError(`${key} must contain objects.`);
    }
  }
  const errors = [];
  const baseUrl = parseBaseUrl(input.baseUrl);
  const names = new Set();

  const cookies = normalizeCookies(input.cookies ?? [], errors);
  const signIn = normalizeSteps(input.signIn ?? [], "signIn", baseUrl, errors);
  const shots = (input.shots ?? []).map((shot, index) => {
    const label = `shots[${index}]`;
    const element = shot.element ?? null;
    if (element !== null && (typeof element !== "string" || element === "")) {
      errors.push(`${label}.element must be a selector string.`);
    }
    return normalizeEntry(shot, label, baseUrl, names, errors, {
      viewport: viewport(shot.viewport ?? size, `${label}.viewport`),
      fullPage: shot.fullPage === true,
      element,
    });
  });
  const clips = (input.clips ?? []).map((clip, index) =>
    normalizeEntry(clip, `clips[${index}]`, baseUrl, names, errors, {
      viewport: viewport(clip.viewport ?? size, `clips[${index}].viewport`),
      pauseMs: clip.pauseMs ?? DEFAULT_CLIP_PAUSE_MS,
    }),
  );

  if (shots.length === 0 && clips.length === 0) {
    errors.push("Add at least one entry to shots or clips.");
  }
  if (errors.length > 0) throw new ShotListError(errors.join("\n"));

  return { baseUrl: baseUrl.origin, viewport: size, cookies, signIn, shots, clips };
}

function parseBaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ShotListError("baseUrl must be an explicit local HTTP(S) URL.");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new ShotListError(`baseUrl must use http or https, not ${url.protocol}`);
  }
  if (!isLocalHostname(url.hostname)) {
    throw new ShotListError(`baseUrl must be a local server, not ${url.hostname}.`);
  }
  return url;
}

function isLocalHostname(hostname) {
  return (
    ["localhost", "127.0.0.1"].includes(hostname) ||
    hostname.endsWith(".localhost")
  );
}

function normalizeCookies(cookies, errors) {
  if (!Array.isArray(cookies)) {
    errors.push("cookies must be a list of { name, value } objects.");
    return [];
  }
  return cookies.map((cookie, index) => {
    for (const key of ["name", "value"]) {
      if (typeof cookie?.[key] !== "string" || cookie[key] === "") {
        errors.push(`cookies[${index}].${key} must be a nonempty string.`);
      }
    }
    return { name: cookie?.name, value: cookie?.value };
  });
}

function normalizeEntry(entry, label, baseUrl, names, errors, extra) {
  if (typeof entry.name !== "string" || !NAME_PATTERN.test(entry.name)) {
    errors.push(
      `${label} needs a name of lowercase letters, digits, and dashes.`,
    );
  } else if (names.has(entry.name)) {
    errors.push(`${label} reuses the name "${entry.name}".`);
  } else {
    names.add(entry.name);
  }

  if (extra.pauseMs !== undefined && (!Number.isFinite(extra.pauseMs) || extra.pauseMs < 0)) {
    errors.push(`${label}.pauseMs must be a nonnegative number.`);
  }

  if (entry.caption !== undefined && typeof entry.caption !== "string") {
    errors.push(`${label}.caption must be a string.`);
  }
  if (!Array.isArray(entry.steps) || !entry.steps.length) {
    errors.push(`${label} needs at least one step.`);
  }

  return {
    name: entry.name,
    caption: entry.caption ?? "",
    steps: normalizeSteps(Array.isArray(entry.steps) ? entry.steps : [], label, baseUrl, errors),
    ...extra,
  };
}

function normalizeSteps(steps, label, baseUrl, errors) {
  return steps.map((step, index) => {
    const where = `${label}.steps[${index}]`;
    const keys = Object.keys(step ?? {}).filter((key) => STEP_TYPES.includes(key));

    if (keys.length !== 1) {
      errors.push(
        `${where} must have exactly one of: ${STEP_TYPES.join(", ")}.`,
      );
      return step;
    }

    const type = keys[0];
    const value = step[type];

    if (step.label !== undefined && (type !== "highlight" || typeof step.label !== "string" ||
        !step.label.trim() || /[\r\n]/.test(step.label))) {
      errors.push(`${where}.label must be a nonempty single line on a highlight.`);
    }
    if (type !== "wait" && type !== "waitForLoad" && (typeof value !== "string" || !value.trim())) {
      errors.push(`${where}.${type} needs a nonempty string.`);
      return step;
    }
    if (type === "highlight" && step.label !== undefined) return { type, value, label: step.label };
    if (type === "goto") {
      if (!URL.canParse(value, baseUrl)) throw new ShotListError(`${where} has an invalid URL.`);
      const url = new URL(value, baseUrl);
      // A path starting with "//" resolves to another host when replayed.
      if (url.origin !== baseUrl.origin || url.pathname.startsWith("//")) {
        errors.push(`${where} goto leaves the selected origin`);
      }
      return { type, value: url.pathname + url.search + url.hash };
    }
    if (type === "fill" || type === "select") {
      return { type, value, text: String(step.text ?? "") };
    }
    if (type === "wait") {
      const milliseconds = Number(value);
      if (!Number.isFinite(milliseconds) || milliseconds < 0) {
        errors.push(`${where} wait must be a nonnegative number.`);
      }
      return { type, value: milliseconds };
    }
    return { type, value };
  });
}
