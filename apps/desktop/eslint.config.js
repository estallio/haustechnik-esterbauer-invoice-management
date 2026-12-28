// Rust build output contains generated JavaScript. ESLint 10 uses the config nearest to each file, so the shared rules
// are taken from the root config and only the ignore is added here.
import root from '../../eslint.config.js'

export default [{ ignores: ['src-tauri/target', 'src-tauri/gen'] }, ...root]
