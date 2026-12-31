// Windows stores numeric versions separately from Explorer's display strings.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const { NtExecutable, NtExecutableResource, Resource } = require('resedit');
const { version } = require('../package.json');

function numbers(text) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:alpha|beta|rc)\.(0|[1-9]\d*))?$/.exec(text);
  assert(match && match[0] === text, 'Expected a release version or numbered alpha, beta or rc');
  const parts = match.slice(1).map(n => Number(n ?? 0));
  assert(parts.every(n => n <= 65535), 'Version component exceeds Windows WORD');
  return parts;
}

function inspect(file, allowSigned = false) {
  const pe = NtExecutable.from(fs.readFileSync(file), { ignoreCert: allowSigned });
  const resources = NtExecutableResource.from(pe);
  const versions = Resource.VersionInfo.fromEntries(resources.entries);
  assert.equal(versions.length, 1, 'Expected a single Windows version block');
  const info = versions[0];
  const langs = info.getAllLanguagesForStringValues();
  assert(langs.length > 0, 'Missing version strings');
  return { pe, resources, info, langs };
}

function verify(file, installer = false) {
  const { pe, info, langs } = inspect(file, true);
  if (!installer) assert.equal(pe.newHeader.fileHeader.machine, 0x8664, 'Expected an x64 application');
  const [major, minor, patch] = numbers(version);
  for (const lang of langs) {
    const { ProductName, ProductVersion, FileVersion } = info.getStringValues(lang);
    assert.equal(ProductName, 'Hailfreq');
    assert.equal(FileVersion, version, 'Wrong Windows file version');
    // Native electron-builder emits a four-part numeric product string on the app.
    assert(ProductVersion === version || (!installer && ProductVersion === `${major}.${minor}.${patch}.0`),
      'Wrong Windows product version');
  }
  for (const key of ['fileVersion', 'productVersion']) {
    assert.equal(info.fixedInfo[`${key}MS`], major * 65536 + minor);
    assert.equal(info.fixedInfo[`${key}LS`] >>> 16, patch);
  }
}

// The private cross-packager deliberately skips electron-builder's editing pass.
// Stamp ONLY its unsigned, already-branded runtime. Never rewrite a signed release.
function stampPortable(file) {
  const { pe, resources, info, langs } = inspect(file);
  assert.equal(pe.newHeader.fileHeader.machine, 0x8664);
  const parts = numbers(version);
  for (const lang of langs) {
    assert.equal(info.getStringValues(lang).ProductName, 'Hailfreq');
    info.setFileVersion(...parts, lang.lang);
    info.setProductVersion(...parts, lang.lang);
    info.setStringValues(lang, { FileVersion: version, ProductVersion: version, CompanyName: 'Hailing Frequency' });
  }
  info.outputToResourceEntries(resources.entries);
  resources.outputResource(pe);
  fs.writeFileSync(file, Buffer.from(pe.generate()));
  verify(file);
}

if (require.main === module) {
  const dir = path.resolve(__dirname, '../release');
  verify(path.join(dir, 'win-unpacked', 'Hailfreq.exe'));
  verify(path.join(dir, `Hailfreq-${version}-x64.exe`), true);
  console.log(`Verified Windows app and installer metadata for ${version}`);
}
module.exports = { numbers, stampPortable, verify };
