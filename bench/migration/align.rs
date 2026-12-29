// The exact suffix-length matrix and traceback from the old alignLines.
use std::time::Instant;

fn pairs(a: &[u32], b: &[u32]) -> Vec<usize> {
    let w = b.len() + 1;
    let mut lengths = vec![0u16; (a.len() + 1) * w];
    for x in (0..a.len()).rev() {
        for y in (0..b.len()).rev() {
            let k = x * w + y;
            lengths[k] = if a[x] == b[y] {
                lengths[k + w + 1] + 1
            } else {
                lengths[k + w].max(lengths[k + 1])
            };
        }
    }
    let mut trace = Vec::new();
    let (mut x, mut y) = (0, 0);
    while x < a.len() && y < b.len() {
        if a[x] == b[y] {
            trace.extend([x, y]);
            x += 1;
            y += 1;
        } else if lengths[(x + 1) * w + y] >= lengths[x * w + y + 1] {
            x += 1;
        } else {
            y += 1;
        }
    }
    trace
}

fn main() {
    let shift: u32 = std::env::args().nth(1).unwrap().parse().unwrap();
    let a: Vec<_> = (0..1900).collect();
    let b: Vec<_> = a.iter().map(|i| (i + shift) % 1900).collect();
    for _ in 0..20 {
        let start = Instant::now();
        let trace = pairs(&a, &b);
        let ns = start.elapsed().as_nanos();
        print!("{ns}");
        for at in trace {
            print!(" {at}");
        }
        println!();
    }
}
