import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

function decodeXml(value = '') {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'");
}

function tag(block, name) {
  const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i'));
  return match ? decodeXml(match[1].trim()) : '';
}

export function normalizeLensName(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/\s*\([^)]*\)\s*$/u, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '');
}

export function parseLensfunXml(xml) {
  const entries = [];
  for (const match of xml.matchAll(/<lens(?:\s[^>]*)?>([\s\S]*?)<\/lens>/gi)) {
    const block = match[1];
    const model = tag(block, 'model');
    if (!model) continue;
    entries.push({
      maker: tag(block, 'maker'),
      model,
      mount: tag(block, 'mount'),
      normalizedModel: normalizeLensName(model),
      corrections: {
        distortion: /<distortion\b/i.test(block),
        vignette: /<vignetting\b/i.test(block),
        chromaticAberration: /<tca\b/i.test(block),
      },
    });
  }
  return entries;
}

function xmlAttribute(xml, name) {
  const match = xml.match(new RegExp(`\\b${name}="([^"]+)"`, 'i'));
  return match ? decodeXml(match[1].trim()) : '';
}

export function parseAdobeLcp(xml, profilePath = '') {
  // LensPrettyName is Adobe's display name; Lens is what the camera writes to
  // EXIF LensModel (e.g. Tamron A058: "E 35-150mm F2.0-F2.8 A058"). Match either.
  const prettyName = xmlAttribute(xml, 'stCamera:LensPrettyName');
  const exifName = xmlAttribute(xml, 'stCamera:Lens');
  const model = prettyName || exifName;
  if (!model) return null;
  return {
    source: 'Adobe LCP',
    maker: xmlAttribute(xml, 'stCamera:Make') || 'Adobe',
    model,
    mount: '',
    normalizedModel: normalizeLensName(model),
    normalizedNames: [...new Set([prettyName, exifName].filter(Boolean).map(normalizeLensName))],
    profilePath,
    corrections: {
      distortion: /<stCamera:PerspectiveModel\b/i.test(xml),
      vignette: /<stCamera:VignetteModel\b/i.test(xml),
      chromaticAberration: /<stCamera:(?:ChromaticAberration|ChromaticRedGreenModel|ChromaticGreenBlueModel)\b/i.test(xml),
    },
  };
}

async function lcpFiles(root, maximumDepth = 6) {
  const files = [];
  const pending = [{ directory: root, depth: 0 }];
  while (pending.length > 0) {
    const { directory, depth } = pending.pop();
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const target = path.join(directory, entry.name);
      if (entry.isDirectory() && depth < maximumDepth) {
        pending.push({ directory: target, depth: depth + 1 });
      }
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.lcp')) files.push(target);
    }
  }
  return files;
}

function unmatched(requestedLens, reason) {
  return {
    source: 'Lensfun',
    matched: false,
    requestedLens: requestedLens || null,
    reason,
    corrections: { distortion: false, vignette: false, chromaticAberration: false },
  };
}

export function applyAutomaticLensDefaults(recipe, { eligible = false, lensProfile } = {}) {
  if (recipe.revision !== 0 || !eligible || !lensProfile?.matched) return recipe;
  const { distortion, vignette, chromaticAberration } = lensProfile.corrections;
  return {
    ...recipe,
    lensCorrection: distortion || vignette || chromaticAberration,
    lensDistortion: distortion,
    lensVignette: vignette,
    lensChromaticAberration: chromaticAberration,
  };
}

export function effectiveLensRecipe(recipe, lensProfile) {
  if (!lensProfile?.matched) {
    return {
      ...recipe,
      lensCorrection: false,
      lensDistortion: false,
      lensVignette: false,
      lensChromaticAberration: false,
      lensProfileSource: null,
      lensProfilePath: null,
    };
  }
  const lensDistortion = recipe.lensDistortion && lensProfile.corrections.distortion;
  const lensVignette = recipe.lensVignette && lensProfile.corrections.vignette;
  const lensChromaticAberration = recipe.lensChromaticAberration
    && lensProfile.corrections.chromaticAberration;
  return {
    ...recipe,
    lensCorrection: lensDistortion || lensVignette || lensChromaticAberration,
    lensDistortion,
    lensVignette,
    lensChromaticAberration,
    lensProfileSource: lensProfile.source,
    lensProfilePath: lensProfile.profilePath ?? null,
  };
}

export class LensfunProfileCatalog {
  constructor(root, { lcpRoot = '' } = {}) {
    this.root = root;
    this.lcpRoot = lcpRoot;
    this.loading = null;
    this.lcpLoading = null;
  }

  async entries() {
    if (!this.loading) {
      this.loading = (async () => {
        const files = (await readdir(this.root, { withFileTypes: true }))
          .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.xml'))
          .map((entry) => path.join(this.root, entry.name));
        const documents = await Promise.all(files.map((file) => readFile(file, 'utf8')));
        return documents.flatMap(parseLensfunXml);
      })();
    }
    return this.loading;
  }

  async lcpEntries() {
    if (!this.lcpRoot) return [];
    if (!this.lcpLoading) {
      this.lcpLoading = (async () => {
        const files = await lcpFiles(this.lcpRoot);
        const documents = await Promise.all(files.map(async (file) => ({
          file,
          xml: await readFile(file, 'utf8'),
        })));
        return documents.map(({ file, xml }) => parseAdobeLcp(xml, file)).filter(Boolean);
      })();
    }
    return this.lcpLoading;
  }

  async match(metadata = {}) {
    const requested = [metadata.LensModel, metadata.LensID]
      .filter(Boolean)
      .map((value) => String(value).trim())
      .filter(Boolean);
    const requestedLens = requested[0] ?? '';
    if (requested.length === 0) return unmatched('', 'no-lens-info');

    const requestedNames = new Set(requested.map(normalizeLensName));
    try {
      const lcpMatches = (await this.lcpEntries())
        .filter((entry) => (entry.normalizedNames ?? [entry.normalizedModel]).some((name) => requestedNames.has(name)));
      if (lcpMatches.length === 1) {
        const [profile] = lcpMatches;
        return {
          source: profile.source,
          matched: true,
          requestedLens,
          maker: profile.maker,
          model: profile.model,
          mount: profile.mount,
          profilePath: profile.profilePath,
          corrections: profile.corrections,
        };
      }
      if (lcpMatches.length > 1) return unmatched(requestedLens, 'ambiguous-match');
    } catch {
      // The private Adobe LCP folder is optional. Fall through to Lensfun.
    }

    let entries;
    try {
      entries = await this.entries();
    } catch {
      return unmatched(requestedLens, 'database-unavailable');
    }

    let matches = entries.filter((entry) => requestedNames.has(entry.normalizedModel));
    const maker = normalizeLensName(metadata.LensMake);
    if (matches.length > 1 && maker) {
      const makerMatches = matches.filter((entry) => normalizeLensName(entry.maker) === maker);
      if (makerMatches.length > 0) matches = makerMatches;
    }
    if (matches.length === 0) return unmatched(requestedLens, 'no-exact-match');
    if (matches.length > 1) return unmatched(requestedLens, 'ambiguous-match');

    const [profile] = matches;
    return {
      source: 'Lensfun',
      matched: true,
      requestedLens,
      maker: profile.maker,
      model: profile.model,
      mount: profile.mount,
      corrections: profile.corrections,
    };
  }
}
