//! The parts of SurfArr Player that talk to the network, with no window
//! attached: finding a tuner (`hdhr`), tidying an address someone typed
//! (`addr`), and relaying the tuner to the player window (`relay`).

pub mod addr;
pub mod hdhr;
pub mod relay;
