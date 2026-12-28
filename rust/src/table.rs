//! Text tables (`formatTable` in `query.ts`).

use crate::js;

/// Format rows under column headings; widths count UTF-16 code units.
pub fn format<C: AsRef<str>, S: AsRef<str>>(columns: &[C], rows: &[Vec<S>]) -> String {
    if columns.is_empty() {
        return "(no results)".into();
    }
    let widths: Vec<usize> = columns
        .iter()
        .enumerate()
        .map(|(index, column)| {
            let cells = rows.iter().map(|row| js::utf16_len(row[index].as_ref())).max().unwrap_or(0);
            cells.max(js::utf16_len(column.as_ref()))
        })
        .collect();
    let mut out = String::new();
    push_row(&mut out, columns, &widths);
    out.push('\n');
    for (index, width) in widths.iter().enumerate() {
        if index > 0 {
            out.push_str("-+-");
        }
        out.push_str(&"-".repeat(*width));
    }
    for row in rows {
        out.push('\n');
        push_row(&mut out, row, &widths);
    }
    out
}

fn push_row<S: AsRef<str>>(out: &mut String, cells: &[S], widths: &[usize]) {
    for (index, cell) in cells.iter().enumerate() {
        if index > 0 {
            out.push_str(" | ");
        }
        out.push_str(&js::pad_end(cell.as_ref(), widths[index]));
    }
}
