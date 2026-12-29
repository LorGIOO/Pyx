use super::*;
use std::io::Write;

fn tmp(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("pyx-sheets-{}", std::process::id()));
    std::fs::create_dir_all(&d).unwrap();
    d.join(name)
}

fn xlsx(path: &Path) {
    let f = std::fs::File::create(path).unwrap();
    let mut z = zip::ZipWriter::new(f);
    let o = zip::write::SimpleFileOptions::default();
    let put = |z: &mut zip::ZipWriter<std::fs::File>, n: &str, s: &str| { z.start_file(n, o).unwrap(); z.write_all(s.as_bytes()).unwrap(); };
    put(&mut z, "xl/workbook.xml", r#"<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Datos" sheetId="1" r:id="rId1"/><sheet name="Cargas &amp; usos" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="Caudal">Datos!$E$4</definedName><definedName name="Usos">'Cargas &amp; usos'!$B$2:$C$2</definedName><definedName name="_xlnm.Print_Area" localSheetId="0">Datos!$A$1:$F$9</definedName></definedNames></workbook>"#);
    put(&mut z, "xl/_rels/workbook.xml.rels", r#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>"#);
    put(&mut z, "xl/sharedStrings.xml", r#"<sst><si><t>S275</t></si><si><r><t>I+D </t></r><r><t>&amp; Co</t></r></si></sst>"#);
    put(&mut z, "xl/worksheets/sheet1.xml", r#"<worksheet><sheetData><row r="4"><c r="E4"><v>12.5</v></c><c r="F4" t="s"><v>0</v></c></row><row r="5"><c r="E5"><f>E4*2</f><v>25</v></c><c r="F5" t="s"><v>1</v></c></row></sheetData></worksheet>"#);
    put(&mut z, "xl/worksheets/sheet2.xml", r#"<worksheet><sheetData><row r="2"><c r="B2" t="inlineStr"><is><t>sobrecarga</t></is></c><c r="C2"><v>3.75</v></c></row></sheetData></worksheet>"#);
    z.finish().unwrap();
}

#[test]
fn works_out_dragged_formulas_nested_ifs_with_text_and_errors() {
    let p = tmp("formulas.xlsx");
    {
        let f = std::fs::File::create(&p).unwrap();
        let mut z = zip::ZipWriter::new(f);
        let o = zip::write::SimpleFileOptions::default();
        let put = |z: &mut zip::ZipWriter<std::fs::File>, n: &str, s: &str| { z.start_file(n, o).unwrap(); z.write_all(s.as_bytes()).unwrap(); };
        put(&mut z, "xl/workbook.xml", r#"<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>"#);
        put(&mut z, "xl/_rels/workbook.xml.rels", r#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>"#);
        // row 65: sigma values; row 66: a nested IF dragged from D66 to G66 (shared formula, no saved results)
        put(&mut z, "xl/worksheets/sheet1.xml", r#"<worksheet><sheetData>
<row r="65"><c r="D65"><v>0.2</v></c><c r="E65"><v>0.45</v></c><c r="F65"><v>0.9</v></c><c r="G65"><v>3</v></c></row>
<row r="66"><c r="D66" t="str"><f t="shared" ref="D66:G66" si="0">IF(D65&lt;0.35,"muy bien",IF(D65&lt;0.5,"bien",IF(D65&lt;1,"moderadam.","mal")))</f></c><c r="E66" t="str"><f t="shared" si="0"/></c><c r="F66" t="str"><f t="shared" si="0"/></c><c r="G66" t="str"><f t="shared" si="0"/></c></row>
<row r="67"><c r="D67"><f>LOG(8,2)</f></c><c r="E67"><f>IFERROR(1/0,"—")</f></c><c r="F67"><f>1/0</f></c><c r="G67"><f>IF(D66="muy bien",1,0)</f></c><c r="H67"><f>STDEV.S(D65:G65)</f></c></row>
</sheetData></worksheet>"#);
        z.finish().unwrap();
    }
    let c = values(p.to_str().unwrap(), None, &["D66:G66".into(), "D67:H67".into()]).unwrap();
    let row = |i: usize| c[i].grid[0].iter().map(|v| match v { Value::String(s) => s.clone(), Value::Number(n) => format!("{}", n.as_f64().unwrap()), other => format!("{other}") }).collect::<Vec<_>>();
    assert_eq!(row(0), vec!["muy bien", "bien", "moderadam.", "mal"]);
    let r1 = row(1);
    assert_eq!(&r1[..4], &["3", "—", "#¡DIV/0!", "1"]);
    assert!(r1[4].starts_with("1.27"), "{r1:?}");
}

#[test]
fn shifts_relative_references_only() {
    assert_eq!(shift_refs("IF(D65<0.35,\"A1\",$B$2+C$3+$D4+SUM(E1:E3))", 1, 2), "IF(F66<0.35,\"A1\",$B$2+E$3+$D5+SUM(G2:G4))");
    assert_eq!(shift_refs("'Hoja 1'!A1*LOG10(B2)", 0, 1), "'Hoja 1'!B1*LOG10(C2)");
}

#[test]
fn gives_the_number_format_excel_shows_each_cell_with() {
    let p = tmp("formatos.xlsx");
    {
        let f = std::fs::File::create(&p).unwrap();
        let mut z = zip::ZipWriter::new(f);
        let o = zip::write::SimpleFileOptions::default();
        let put = |z: &mut zip::ZipWriter<std::fs::File>, n: &str, s: &str| { z.start_file(n, o).unwrap(); z.write_all(s.as_bytes()).unwrap(); };
        put(&mut z, "xl/workbook.xml", r#"<workbook xmlns:r="r"><sheets><sheet name="H" sheetId="1" r:id="rId1"/></sheets></workbook>"#);
        put(&mut z, "xl/_rels/workbook.xml.rels", r#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>"#);
        put(&mut z, "xl/styles.xml", r#"<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="0.000"/></numFmts><cellStyleXfs><xf numFmtId="4"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="20"/><xf numFmtId="164"/><xf numFmtId="9"/></cellXfs></styleSheet>"#);
        put(&mut z, "xl/worksheets/sheet1.xml", r#"<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>0.415972222</v></c><c r="B1" s="2"><v>1.5</v></c><c r="C1" s="3"><v>0.25</v></c><c r="D1"><v>7</v></c></row></sheetData></worksheet>"#);
        z.finish().unwrap();
    }
    let c = values(p.to_str().unwrap(), None, &["A1:D1".into()]).unwrap();
    assert_eq!(c[0].formats, vec![vec![Some("h:mm".to_string()), Some("0.000".to_string()), Some("0%".to_string()), None]]);
}

#[test]
fn reads_cells_ranges_formulas_and_sheets_of_an_xlsx() {
    let p = tmp("libro.xlsx");
    xlsx(&p);
    let refs: Vec<String> = ["E4", "E4:E5", "E4:F5", "F5", "'Cargas & usos'!B2:C2", "Nada!A1", "ZZ"].iter().map(|s| s.to_string()).collect();
    let v = values(p.to_str().unwrap(), Some("Datos".into()), &refs).unwrap();
    assert_eq!(v[0].grid, vec![vec![serde_json::json!(12.5)]]);
    assert_eq!(v[1].grid, vec![vec![serde_json::json!(12.5)], vec![serde_json::json!(25.0)]]); // a formula's saved result
    assert_eq!(v[2].grid[0][1], serde_json::json!("S275"));
    assert_eq!(v[3].grid, vec![vec![serde_json::json!("I+D & Co")]]);
    assert_eq!(v[4].grid, vec![vec![serde_json::json!("sobrecarga"), serde_json::json!(3.75)]]);
    assert!(!v[5].ok && v[5].error.contains("Datos"));
    assert!(!v[6].ok);
}

#[test]
fn resolves_names_defined_in_the_workbook_and_lists_sheets() {
    let p = tmp("nombres.xlsx");
    xlsx(&p);
    let ps = p.to_string_lossy().to_string();
    let v = values(&ps, None, &["Caudal".into(), "usos".into(), "Nada".into()]).unwrap();
    assert_eq!(v[0].grid, vec![vec![serde_json::json!(12.5)]]);
    assert_eq!(v[1].grid, vec![vec![serde_json::json!("sobrecarga"), serde_json::json!(3.75)]]);
    assert!(!v[2].ok);
    assert_eq!(sheet_names(&ps).unwrap(), vec!["Datos".to_string(), "Cargas & usos".to_string()]);
}

#[test]
fn merged_cells_missing_addresses_and_formulas_without_results() {
    let p = tmp("raro.xlsx");
    {
        let f = std::fs::File::create(&p).unwrap();
        let mut z = zip::ZipWriter::new(f);
        let o = zip::write::SimpleFileOptions::default();
        let put = |z: &mut zip::ZipWriter<std::fs::File>, n: &str, s: &str| { z.start_file(n, o).unwrap(); z.write_all(s.as_bytes()).unwrap(); };
        put(&mut z, "xl/workbook.xml", r#"<workbook xmlns:r="r"><sheets><sheet name="Sedimentos" sheetId="1" r:id="rId1"/></sheets></workbook>"#);
        put(&mut z, "xl/_rels/workbook.xml.rels", r#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>"#);
        put(&mut z, "xl/sharedStrings.xml", r#"<sst><si><t>arena</t></si></sst>"#);
        // C18:E18 merged (value in C18); row 2 has cells without r="…";
        // B4/B5 are formulas with no saved result.
        put(&mut z, "xl/worksheets/sheet1.xml", r#"<worksheet><sheetData>
          <row r="2"><c><v>1.5</v></c><c t="s"><v>0</v></c></row>
          <row r="3"><c r="A3"><v>2</v></c><c r="B3"><v>3</v></c></row>
          <row r="4"><c r="B4"><f>A3*B3+SUM(A3:B3)</f></c></row>
          <row r="5"><c r="B5"><f>ROUND(B4/7,2)&amp;" kg"</f></c><c r="C5"><f>XLOOKUP(A3,A3:B3,2)</f></c></row>
          <row r="18"><c r="C18"><v>42.7</v></c><c r="D18"/><c r="E18"/></row>
        </sheetData><mergeCells><mergeCell ref="C18:E18"/></mergeCells></worksheet>"#);
        z.finish().unwrap();
    }
    let ps = p.to_string_lossy().to_string();
    let v = values(&ps, Some("Sedimentos".into()), &["D18".into(), "A2".into(), "B2".into(), "B4".into(), "B5".into(), "C5".into()]).unwrap();
    assert_eq!(v[0].grid, vec![vec![serde_json::json!(42.7)]]);
    assert_eq!(v[1].grid, vec![vec![serde_json::json!(1.5)]]);
    assert_eq!(v[2].grid, vec![vec![serde_json::json!("arena")]]);
    assert_eq!(v[3].grid, vec![vec![serde_json::json!(11.0)]]);
    assert_eq!(v[4].grid, vec![vec![serde_json::json!("1.57 kg")]]);
    // shown as an error in the document (the table keeps its columns), with the reason
    assert!(v[5].ok && v[5].error.contains("XLOOKUP") && v[5].grid == vec![vec![serde_json::json!("#¡VALOR!")]], "{:?}", v[5].grid);
}

#[test]
fn reads_a_spanish_csv_and_rereads_it_when_it_changes() {
    let p = tmp("cargas.csv");
    std::fs::write(&p, "carga;valor\nPeso propio;0,49\n\"Tablero; madera\";1.234,5\n").unwrap();
    let refs: Vec<String> = ["B2", "A3", "B3", "A1:B1"].iter().map(|s| s.to_string()).collect();
    let v = values(p.to_str().unwrap(), None, &refs).unwrap();
    assert_eq!(v[0].grid[0][0], serde_json::json!(0.49));
    assert_eq!(v[1].grid[0][0], serde_json::json!("Tablero; madera"));
    assert_eq!(v[2].grid[0][0], serde_json::json!(1234.5));
    assert_eq!(v[3].grid[0], vec![serde_json::json!("carga"), serde_json::json!("valor")]);
    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(&p, "carga;valor\nPeso propio;7\n").unwrap();
    let v = values(p.to_str().unwrap(), None, &["B2".to_string()]).unwrap();
    assert_eq!(v[0].grid[0][0], serde_json::json!(7.0));
}

fn photo(rows: &[&[&str]]) -> Photo {
    let mut g: Grid = HashMap::new();
    for (i, row) in rows.iter().enumerate() {
        for (j, v) in row.iter().enumerate() {
            if !v.is_empty() {
                g.insert((i as u32 + 1, j as u32 + 1), number(v));
            }
        }
    }
    photo_of(&g)
}

#[test]
fn a_cell_follows_inserted_and_deleted_rows_and_columns() {
    let old = photo(&[&["Perfil", "P1", "P2"], &["Mz", "0.5", "0.7"], &["s", "0.12", "0.13"], &["K", "1", "2"]]);
    // a column inserted before B and a row inserted before row 3
    let new = photo(&[&["Perfil", "", "P1", "P2"], &["Mz", "", "0.5", "0.7"], &["nueva", "", "9", "9"], &["s", "", "0.12", "0.13"], &["K", "", "1", "2"]]);
    let sh = shift_between(&old, &new).expect("moved");
    assert_eq!(moved_ref("B2", &sh).unwrap(), Some("C2".into()));
    assert_eq!(moved_ref("C3", &sh).unwrap(), Some("D4".into()));
    assert_eq!(moved_ref("Datos!$B$4:C4", &sh).unwrap(), Some("Datos!$C$5:D5".into()));
    assert_eq!(moved_ref("A1", &sh).unwrap(), None);
    // the row of «s» deleted
    let gone = photo(&[&["Perfil", "P1", "P2"], &["Mz", "0.5", "0.7"], &["K", "1", "2"]]);
    let sh = shift_between(&old, &gone).expect("moved");
    assert!(moved_ref("B3", &sh).is_err());
    assert_eq!(moved_ref("B4", &sh).unwrap(), Some("B3".into()));
    // a value edited in place: nothing moves
    let edited = photo(&[&["Perfil", "P1", "P2"], &["Mz", "0.5", "0.8"], &["s", "0.12", "0.13"], &["K", "1", "2"]]);
    assert!(shift_between(&old, &edited).is_none());
}

#[test]
fn track_follows_a_column_inserted_in_the_file() {
    let p = tmp("ancla.csv");
    std::fs::write(&p, "Perfil;P1;P2\nMz;0,5;0,7\ns;0,12;0,13\n").unwrap();
    let path = p.to_string_lossy().to_string();
    let proj = format!("proj-{}", std::process::id());
    let refs = vec!["B2".to_string(), "C3".to_string()];
    let first = track(&proj, &path, None, &refs, true).unwrap();
    assert!(first.iter().all(|t| t.moved.is_none()));
    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(&p, "Perfil;Nueva;P1;P2\nMz;;0,5;0,7\ns;;0,12;0,13\n").unwrap();
    let t = track(&proj, &path, None, &refs, false).unwrap();
    assert_eq!(t[0].moved.as_deref(), Some("C2"));
    assert_eq!(t[1].moved.as_deref(), Some("D3"));
    // after the commit (the document says C2 / D3), nothing moves any more
    track(&proj, &path, None, &["C2".to_string(), "D3".to_string()], true).unwrap();
    let again = track(&proj, &path, None, &["C2".to_string()], false).unwrap();
    assert!(again[0].moved.is_none());
    let _ = std::fs::remove_file(photos_file(&proj, &path));
}

fn csv_rows(rows: &[Vec<String>]) -> String {
    rows.iter().map(|r| r.join(";")).collect::<Vec<_>>().join("\n") + "\n"
}

/// A sheet like a real one: a header row and `n` rows «Elemento i;v;w».
fn sheet(n: usize, skip: Option<usize>) -> Vec<Vec<String>> {
    let mut v = vec![vec!["Nombre".into(), "Valor".into(), "Peso".into()]];
    for i in 1..=n {
        if Some(i) == skip {
            continue;
        }
        v.push(vec![format!("Elemento {i}"), format!("{},5", i * 7), format!("{}", i * 3 + 1)]);
    }
    v
}

fn track_case(name: &str, before: &str, after: &str, refs: &[&str]) -> Vec<Track> {
    let p = tmp(name);
    std::fs::write(&p, before).unwrap();
    let path = p.to_string_lossy().to_string();
    let proj = format!("proj-{name}-{}", std::process::id());
    let refs: Vec<String> = refs.iter().map(|s| s.to_string()).collect();
    track(&proj, &path, None, &refs, true).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(30));
    std::fs::write(&p, after).unwrap();
    let t = track(&proj, &path, None, &refs, false).unwrap();
    let _ = std::fs::remove_file(photos_file(&proj, &path));
    t
}

#[test]
fn a_cell_follows_a_row_deleted_above_it() {
    // \celda{B44} with row 10 deleted: B43
    let t = track_case("borrar.csv", &csv_rows(&sheet(60, None)), &csv_rows(&sheet(60, Some(9))), &["B44", "C5"]);
    assert_eq!(t[0].moved.as_deref(), Some("B43"));
    assert!(t[1].moved.is_none() && t[1].error.is_empty());
}

#[test]
fn a_cell_follows_a_small_change_in_a_large_sheet() {
    // 900 rows; one deleted and one inserted lower down: the sheet keeps its
    // size and almost every cell its place, but the cell between them moved
    let mut after = sheet(900, Some(20));
    after.insert(60, vec!["Nueva".into(), "1,1".into(), "2".into()]);
    let t = track_case("grande.csv", &csv_rows(&sheet(900, None)), &csv_rows(&after), &["B40", "B800"]);
    assert_eq!(t[0].moved.as_deref(), Some("B39"));
    assert!(t[1].moved.is_none());
}

#[test]
fn a_cell_cut_and_pasted_elsewhere_is_found_again() {
    // the block «Total» moved from E2:F3 to H10:I11
    let before = "Nombre;Valor;;;Concepto;Importe\nA;1;;;Total;123,45\nB;2;;;IVA;21\n";
    let after = "Nombre;Valor\nA;1\nB;2\n;;\n;;\n;;\n;;\n;;\n;;\n;;;;;;;Concepto;Importe\n;;;;;;;Total;123,45\n;;;;;;;IVA;21\n";
    let t = track_case("mover.csv", before, after, &["F2", "$F$3", "B2"]);
    assert_eq!(t[0].moved.as_deref(), Some("I11"));
    assert_eq!(t[1].moved.as_deref(), Some("$I$12"));
    assert!(t[2].moved.is_none());
}

#[test]
fn a_value_edited_in_place_does_not_move_its_cell() {
    let t = track_case("editar.csv", &csv_rows(&sheet(30, None)), &csv_rows(&sheet(30, None)).replace("70,5", "99,9"), &["B11"]);
    assert!(t[0].moved.is_none() && t[0].error.is_empty());
}

/// A workbook whose sheet S holds these cells: `=…` a formula with no saved
/// result, a number, or a text.
fn book_of(name: &str, cells: &[(String, String)]) -> String {
    let p = tmp(name);
    let mut z = zip::ZipWriter::new(std::fs::File::create(&p).unwrap());
    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let body: String = cells.iter().map(|(at, v)| match v.strip_prefix('=') {
        Some(f) => format!(r#"<c r="{at}"><f>{}</f></c>"#, esc(f)),
        None if v.parse::<f64>().is_ok() => format!(r#"<c r="{at}"><v>{v}</v></c>"#),
        None if v.starts_with('#') => format!(r#"<c r="{at}" t="e"><v>{v}</v></c>"#),
        None => format!(r#"<c r="{at}" t="str"><v>{}</v></c>"#, esc(v)),
    }).collect();
    for (n, x) in [
        ("xl/workbook.xml", r#"<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>"#.to_string()),
        ("xl/_rels/workbook.xml.rels", r#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>"#.to_string()),
        ("xl/worksheets/sheet1.xml", format!("<worksheet><sheetData><row>{body}</row></sheetData></worksheet>")),
    ] {
        z.start_file(n, zip::write::SimpleFileOptions::default()).unwrap();
        z.write_all(x.as_bytes()).unwrap();
    }
    z.finish().unwrap();
    p.to_string_lossy().to_string()
}

#[test]
fn works_formulas_out_as_excel_does() {
    // A1:C3 a table; D1 0; D2 empty; D3 a text; E1 an error
    let data = [("A1", "1"), ("B1", "10"), ("C1", "uno"), ("A2", "2"), ("B2", "20"), ("C2", "dos"), ("A3", "3"), ("B3", "30"), ("C3", "tres"), ("D1", "0"), ("D3", "texto"), ("E1", "#DIV/0!")];
    let cases = [
        // the argument that is not used may fail
        ("IF(D1=0,0,B1/D1)", "0.0"), ("IF(A1=1,5,NA())", "5.0"), ("IFS(A1=1,7,TRUE,1/0)", "7.0"), ("CHOOSE(2,1/0,8)", "8.0"),
        ("IFERROR(B1/D1+3,9)", "9.0"), ("IFERROR(E1,4)", "4.0"), ("ISERROR(B1/D1)", "true"),
        // an error in a cell is an error in what uses it
        ("SUM(A1:E1)", "\"#DIV/0!\""), ("E1*2", "\"#DIV/0!\""),
        // operations on ranges
        ("SUMPRODUCT(A1:A3*B1:B3)", "140.0"), ("SUMPRODUCT((A1:A3>1)*B1:B3)", "50.0"), ("SUMPRODUCT(A1:A3,B1:B3)", "140.0"),
        ("INDEX(A1:C3,2,3)", "\"dos\""), ("INDEX(A1:C1,3)", "\"uno\""), ("INDEX(B1:B3,MATCH(2.5,A1:A3))", "20.0"),
        ("VLOOKUP(2,A1:C3,3,FALSE)", "\"dos\""), ("VLOOKUP(2.9,A1:C3,2)", "20.0"), ("VLOOKUP(9,A1:C3,2,FALSE)", "\"#N/A\""), ("MATCH(\"TR*\",C1:C3,0)", "3.0"),
        // rounding on 15 digits, as Excel
        ("ROUNDUP(0.07,2)", "0.07"), ("ROUND(1.005,2)", "1.01"), ("ROUND(-2.5,0)", "-3.0"), ("FLOOR(0.3,0.1)", "0.30000000000000004"), ("ROUND(1234.5,-2)", "1200.0"),
        // precedence
        ("-2^2", "4.0"), ("2^3^2", "64.0"), ("2^-1", "0.5"), ("50%*4", "2.0"), ("1+2&\"m\"", "\"3m\""),
        // empty cells and texts
        ("D2=0", "true"), ("D2=\"\"", "true"), ("D1=\"\"", "false"), ("IF(D1=\"\",\"vacía\",1)", "1.0"), ("D3>1000", "true"), ("D2", "0.0"),
        ("AVERAGEIF(A1:A3,\">1\",B1:B3)", "25.0"), ("AVERAGE(A1:D2)", "6.6"), ("COUNTIF(C1:C3,\"*o*\")", "2.0"), ("COUNTA(A1:D3)", "11.0"),
        ("TEXT(2.345,\"0.00\")", "\"2.35\""), ("TEXT(0.256,\"0.0%\")", "\"25.6%\""), ("(-8)^0.5", "\"#¡NUM!\""),
    ];
    let mut cells: Vec<(String, String)> = data.iter().map(|(a, v)| (a.to_string(), v.to_string())).collect();
    for (i, (f, _)) in cases.iter().enumerate() {
        cells.push((format!("H{}", i + 1), format!("={f}")));
    }
    let v = values(&book_of("excel.xlsx", &cells), None, &[format!("H1:H{}", cases.len())]).unwrap();
    let wrong: Vec<String> = cases.iter().zip(&v[0].grid).filter(|((_, want), got)| got[0].to_string() != *want).map(|((f, want), got)| format!("{f} = {} (Excel: {want})", got[0])).collect();
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn follows_long_chains_of_formulas_and_notices_a_circle() {
    // a running total down the sheet, one up, a chain that doubles, a circle
    let mut cells = vec![("A1".to_string(), "1".to_string()), ("B2000".to_string(), "1".to_string()), ("C1".to_string(), "1".to_string())];
    for r in 2..=2000 {
        cells.push((format!("A{r}"), format!("=A{}+1", r - 1)));
        cells.push((format!("B{}", 2001 - r), format!("=B{}+1", 2002 - r)));
        if r <= 60 {
            cells.push((format!("C{r}"), format!("=C{0}+C{0}", r - 1)));
        }
    }
    cells.push(("D1".into(), "=D2".into()));
    cells.push(("D2".into(), "=D1+1".into()));
    let v = values(&book_of("cadena.xlsx", &cells), None, &["A2000".into(), "B1".into(), "C60".into(), "D1".into()]).unwrap();
    assert_eq!(v[0].grid[0][0], serde_json::json!(2000.0));
    assert_eq!(v[1].grid[0][0], serde_json::json!(2000.0));
    assert_eq!(v[2].grid[0][0], serde_json::json!(2f64.powi(59)));
    assert!(v[3].error.contains("circular"), "{}", v[3].error);
}
