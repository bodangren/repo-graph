//! Deterministic TypeScript project for benchmark runs (`generator.ts`).

use crate::js;
use crate::model::Result;
use std::fs;

const TSCONFIG: &str = r#"{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "strict": true
  },
  "include": [
    "src/**/*.ts"
  ]
}
"#;

/// Write a project whose modules form one import chain.
pub fn generate(directory: &str, files: u64, seed: u32) -> Result<()> {
    let source_directory = js::join(directory, "src");
    fs::create_dir_all(&source_directory)?;
    fs::write(js::join(directory, "tsconfig.json"), TSCONFIG)?;
    for index in 0..files {
        fs::write(js::join(&source_directory, &format!("module{index}.ts")), module(index, seed))?;
    }
    Ok(())
}

fn module(i: u64, seed: u32) -> String {
    let offset = (u64::from(seed) + i * 31) % 997;
    let (import, input) = match i.checked_sub(1) {
        Some(previous) => (format!("import {{ value{previous} }} from \"./module{previous}\";\n"), format!("value{previous} + ")),
        None => Default::default(),
    };
    format!(
        "{import}export function value{i}(input = {offset}): number {{
  return {input}input + {i};
}}

export function helper{i}(value: number): number {{
  return value{i}(value);
}}

export function adjust{i}(value: number): number {{
  return helper{i}(value) + {offset};
}}

export function combine{i}(left: number, right: number): number {{
  return adjust{i}(left) + right;
}}

export function normalize{i}(value: number): number {{
  return combine{i}(value, {i});
}}

export function evaluate{i}(value: number): number {{
  return normalize{i}(value);
}}
"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chains_modules() {
        assert!(module(0, 996).starts_with("export function value0(input = 996): number {\n  return input + 0;\n}\n\nexport function helper0("));
        assert!(module(2, 996).starts_with("import { value1 } from \"./module1\";\nexport function value2(input = 61): number {\n  return value1 + input + 2;\n"));
    }
}
