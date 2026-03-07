const isBuild = process.argv.includes('build')

export default {
  base: isBuild ? '/hiveisbeautiful/' : '/',
}
