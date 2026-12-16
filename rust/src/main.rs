// AudioForge pactl-parse benchmark helper by A.R.J.
// Reads `pactl list sinks` text on stdin and prints
// "<count> <volumePercentSum> <checksum>" using the same rules as the
// JavaScript parser in core.js (128-device cap, per-channel percent
// averaged and rounded). Benchmark only; not shipped unless measured
// faster than JavaScript including process spawn.
use std::io::{self, Read};

fn main() {
    let mut text = String::new();
    if io::stdin().read_to_string(&mut text).is_err() {
        println!("0 0 0");
        return;
    }
    let mut count: u64 = 0;
    let mut volume_sum: u64 = 0;
    let mut checksum: u64 = 0;
    let mut in_sink = false;
    for line in text.lines() {
        if line.starts_with("Sink #") {
            if count >= 128 {
                in_sink = false;
                continue;
            }
            count += 1;
            in_sink = true;
            continue;
        }
        if !in_sink {
            continue;
        }
        let trimmed = line.trim_start_matches('\t');
        if let Some(rest) = trimmed.strip_prefix("Volume:") {
            // front-left: 32768 /  50% / -18.06 dB, ...
            let mut percents: Vec<u64> = Vec::new();
            for part in rest.split('/') {
                let part = part.trim();
                if let Some(p) = part.strip_suffix('%') {
                    if let Ok(v) = p.trim().parse::<u64>() {
                        percents.push(v);
                    }
                }
            }
            if !percents.is_empty() {
                let avg = (percents.iter().sum::<u64>() as f64 / percents.len() as f64).round() as u64;
                volume_sum += avg;
                checksum = checksum.wrapping_add(avg.wrapping_mul(count));
            }
        }
        if let Some(name) = trimmed.strip_prefix("Name:") {
            for b in name.trim().bytes() {
                checksum = checksum.wrapping_add(b as u64);
            }
        }
    }
    println!("{} {} {}", count, volume_sum, checksum);
}
