//! Runs the relay by hand: `cargo run --example relay -- 192.168.1.50:5004`.
//! Prints the address to put in front of tuner paths, and what was found
//! on the network.
use std::time::Duration;
use surfarr_player_core::{addr, hdhr, relay::Relay};

fn main() {
    for tuner in hdhr::discover(Duration::from_millis(1500), &[]) {
        println!("found {} at {}", tuner.device_id, tuner.base_url);
    }
    let relay = Relay::start().expect("could not start the relay");
    match std::env::args().nth(1).as_deref().and_then(addr::parse_base) {
        Some(base) => relay.set_target(base),
        None => eprintln!("give a tuner address, e.g. 192.168.1.50:5004"),
    }
    println!("{}", relay.base_url());
    loop {
        std::thread::sleep(Duration::from_secs(3600));
    }
}
