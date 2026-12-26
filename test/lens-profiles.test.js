import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  applyAutomaticLensDefaults,
  effectiveLensRecipe,
  LensfunProfileCatalog,
  normalizeLensName,
  parseAdobeLcp,
  parseLensfunXml,
} from '../src/lens-profiles.js';

const xml = `<?xml version="1.0"?>
<lensdatabase>
  <lens>
    <maker>Sony</maker><model>FE 20-70mm f/4 G</model><mount>Sony E</mount>
    <calibration><distortion model="ptlens"/><tca model="poly3"/><vignetting model="pa"/></calibration>
  </lens>
  <lens>
    <maker>Sony</maker><model>FE 35mm f/1.4 GM (SEL35F14GM)</model><mount>Sony E</mount>
    <calibration><distortion model="ptlens"/></calibration>
  </lens>
</lensdatabase>`;

test('parses Lensfun correction coverage and normalizes EXIF spelling', () => {
  const entries = parseLensfunXml(xml);
  assert.equal(entries.length, 2);
  assert.equal(normalizeLensName('FE 20-70mm F4 G'), normalizeLensName(entries[0].model));
  assert.equal(normalizeLensName('FE 35mm F1.4 GM'), normalizeLensName(entries[1].model));
  assert.deepEqual(entries[0].corrections, {
    distortion: true, vignette: true, chromaticAberration: true,
  });
  assert.deepEqual(entries[1].corrections, {
    distortion: true, vignette: false, chromaticAberration: false,
  });
});

test('parses an Adobe LCP and prefers an exact private profile over Lensfun', async () => {
  const lensfunRoot = await mkdtemp(path.join(os.tmpdir(), 'lr-film-lensfun-lcp-'));
  const lcpRoot = await mkdtemp(path.join(os.tmpdir(), 'lr-film-adobe-lcp-'));
  await writeFile(path.join(lensfunRoot, 'sony.xml'), xml);
  const lcp = `<rdf:Description stCamera:Make="SONY" stCamera:Lens="TAMRON 35-100mm F2.8 A078 E" stCamera:LensPrettyName="TAMRON 35-100mm F2.8 A078 E"><stCamera:PerspectiveModel><stCamera:VignetteModel/></stCamera:PerspectiveModel></rdf:Description>`;
  const lcpPath = path.join(lcpRoot, 'a078.lcp');
  await writeFile(lcpPath, lcp);
  assert.deepEqual(parseAdobeLcp(lcp, lcpPath)?.corrections, {
    distortion: true, vignette: true, chromaticAberration: false,
  });

  const catalog = new LensfunProfileCatalog(lensfunRoot, { lcpRoot });
  const match = await catalog.match({ LensModel: 'TAMRON 35-100mm F2.8 A078 E' });
  assert.equal(match.matched, true);
  assert.equal(match.source, 'Adobe LCP');
  assert.equal(match.profilePath, lcpPath);
});

test('matches exact normalized Lensfun profiles and fails closed', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-lensfun-'));
  await writeFile(path.join(root, 'sony.xml'), xml);
  const catalog = new LensfunProfileCatalog(root);

  const match = await catalog.match({ LensMake: 'Sony', LensModel: 'FE 20-70mm F4 G' });
  assert.equal(match.matched, true);
  assert.equal(match.model, 'FE 20-70mm f/4 G');
  assert.equal(match.corrections.vignette, true);

  const missing = await catalog.match({ LensModel: 'FE 99mm F1.0 GM' });
  assert.equal(missing.matched, false);
  assert.equal(missing.reason, 'no-exact-match');
  assert.deepEqual(missing.corrections, {
    distortion: false, vignette: false, chromaticAberration: false,
  });
});

test('enables only covered corrections for new eligible Sony RAW recipes', () => {
  const recipe = {
    revision: 0, lensCorrection: false,
    lensDistortion: false, lensVignette: false, lensChromaticAberration: false,
  };
  const lensProfile = {
    matched: true,
    corrections: { distortion: true, vignette: false, chromaticAberration: true },
  };
  assert.deepEqual(applyAutomaticLensDefaults(recipe, { eligible: true, lensProfile }), {
    revision: 0, lensCorrection: true,
    lensDistortion: true, lensVignette: false, lensChromaticAberration: true,
  });
  assert.equal(applyAutomaticLensDefaults(recipe, { eligible: false, lensProfile }), recipe);
});

test('fails closed at render time and intersects saved intent with profile coverage', () => {
  const recipe = {
    lensCorrection: true,
    lensDistortion: true, lensVignette: true, lensChromaticAberration: true,
  };
  assert.deepEqual(effectiveLensRecipe(recipe, { matched: false }), {
    lensCorrection: false,
    lensDistortion: false, lensVignette: false, lensChromaticAberration: false,
    lensProfileSource: null, lensProfilePath: null,
  });
  assert.deepEqual(effectiveLensRecipe(recipe, {
    matched: true,
    corrections: { distortion: true, vignette: false, chromaticAberration: true },
  }), {
    lensCorrection: true,
    lensDistortion: true, lensVignette: false, lensChromaticAberration: true,
    lensProfileSource: undefined, lensProfilePath: null,
  });
});

test('matches an Adobe LCP by the EXIF lens name when its display name differs', async () => {
  const lensfunRoot = await mkdtemp(path.join(os.tmpdir(), 'lr-film-lensfun-exifname-'));
  const lcpRoot = await mkdtemp(path.join(os.tmpdir(), 'lr-film-adobe-lcp-exifname-'));
  const lcp = `<rdf:Description stCamera:Make="SONY" stCamera:Lens="E 35-150mm F2.0-F2.8 A058" stCamera:LensPrettyName="TAMRON 35-150mm F2-2.8 Di III VXD A058"><stCamera:PerspectiveModel><stCamera:VignetteModel/></stCamera:PerspectiveModel></rdf:Description>`;
  const lcpPath = path.join(lcpRoot, 'a058.lcp');
  await writeFile(lcpPath, lcp);
  const catalog = new LensfunProfileCatalog(lensfunRoot, { lcpRoot });
  const byExif = await catalog.match({ LensModel: 'E 35-150mm F2.0-F2.8 A058' });
  assert.equal(byExif.matched, true);
  assert.equal(byExif.profilePath, lcpPath);
  assert.equal((await catalog.match({ LensModel: 'TAMRON 35-150mm F2-2.8 Di III VXD A058' })).matched, true);
  assert.equal((await catalog.match({ LensModel: 'E 70-180mm F2.8 A065' })).matched, false);
});
