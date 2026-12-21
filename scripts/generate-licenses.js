const fs = require('fs')
const path = require('path')

const packageJsonPath = path.join(__dirname, '..', 'package.json')
const outPath = path.join(__dirname, '..', 'src', 'json', 'licenses.json')

const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'))
const deps = { ...packageJson.dependencies, ...packageJson.devDependencies }
const packages = require('../package-lock.json').packages
const entries = Object.entries(deps).map(([name, version]) => [name, version, 'node_modules/' + name])

// overrides로 버전을 지정한 간접 의존성도 실제 설치 경로와 버전별로 표시한다.
for (const [specifier, version] of Object.entries(packageJson.overrides ?? {})) {
  const name = specifier.replace(/@[^@/]+$/, '')
  const folder = 'node_modules/' + name
  const location = Object.keys(packages).find(
    (key) => (key === folder || key.endsWith('/' + folder)) && packages[key].version === version,
  )
  if (location && !entries.some(([pkg, , key]) => pkg === name && packages[key]?.version === version)) {
    entries.push([name, version, location])
  }
}
const result = []
const bundledAssets = [
  {
    name: 'Pretendard Variable',
    version: '1.3.9',
    license: 'OFL-1.1',
    repository: 'https://github.com/orioncactus/pretendard',
  },
]

for (const [name, declaredVersion, location] of entries) {
  const pkgDir = path.join(__dirname, '..', location)
  let version = declaredVersion
  let license = packages[location]?.license ?? ''
  let repository = ''
  try {
    const pkgPath = path.join(pkgDir, 'package.json')
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      license = pkg.license || (Array.isArray(pkg.licenses) ? pkg.licenses.map((l) => l.type).join(', ') : '') || '-'
      repository = typeof pkg.repository === 'object' ? pkg.repository?.url : pkg.repository || ''
      version = pkg.version || version
    }
  } catch {
    license = '-'
  }
  result.push({ name, version, license, repository })
}

result.push(...bundledAssets)

result.sort((a, b) => a.name.localeCompare(b.name))

const outDir = path.dirname(outPath)
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf8')
console.log('Licenses written to', outPath)
