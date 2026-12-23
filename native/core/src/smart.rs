//! What's in a photo, who's in it, and what's written in it, worked out on this device by small models (src/core/photoAI.ts,
//! people.ts, textSearch.ts). Nothing here knows about files or Telegram.
pub mod eyes;
pub mod faces;
mod narrow;
pub mod pdf;
pub mod words;

use rten::{Model, RunOptions, ThreadPool};
use rten_tensor::prelude::*;
use rten_tensor::{NdTensor, Tensor};
use std::path::Path;
use std::sync::{Arc, LazyLock};

/// Half of the device at most: people are using it.
static HALF: LazyLock<Arc<ThreadPool>> = LazyLock::new(|| Arc::new(ThreadPool::with_num_threads(std::thread::available_parallelism().map_or(1, |n| n.get().div_ceil(2).min(4)))));

type Out = Result<Vec<Tensor<f32>>, String>;

fn load(at: &Path) -> Result<Model, String> {
    Model::load_file(at).map_err(|e| e.to_string())
}
/// One with weights of 8 bits. Processors other than Intel's and AMD's have room for them as they are.
fn load_small(at: &Path) -> Result<Model, String> {
    if !cfg!(target_arch = "x86_64") {
        return load(at);
    }
    let mut b = std::fs::read(at).map_err(|e| e.to_string())?;
    narrow::narrow(&mut b).filter(|n| *n > 0).ok_or("The model isn't written as expected")?;
    Model::load(b).map_err(|e| e.to_string())
}
fn options() -> Option<RunOptions> {
    Some(RunOptions::default().with_thread_pool(Some(HALF.clone())))
}
/// A picture in, all outputs out, in the model's order.
fn seen(m: &Model, input: &str, shape: [usize; 4], data: Vec<f32>) -> Out {
    let id = m.node_id(input).map_err(|e| e.to_string())?;
    let out = m.run(vec![(id, NdTensor::from_data(shape, data).into())], m.output_ids(), options()).map_err(|e| e.to_string())?;
    out.into_iter().map(|v| v.try_into().map_err(|_| "not numbers".to_string())).collect()
}
fn flat(t: &Tensor<f32>) -> Vec<f32> {
    t.iter().copied().collect()
}

pub fn unit(v: &[f32]) -> Vec<f32> {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    v.iter().map(|x| x / if n > 0.0 { n } else { 1.0 }).collect()
}

/// Numbers kept as small whole ones: a quarter of the room. `s` turns them back.
#[derive(Clone, Debug, PartialEq)]
pub struct Small {
    pub q: Vec<i8>,
    pub s: f32,
}
impl Small {
    pub fn of(v: &[f32]) -> Small {
        let most = v.iter().fold(0f32, |m, x| m.max(x.abs()));
        let s = 127.0 / if most > 0.0 { most } else { 1.0 };
        Small { q: v.iter().map(|x| (x * s).round() as i8).collect(), s }
    }
    pub fn full(&self) -> Vec<f32> {
        self.q.iter().map(|q| f32::from(*q) / self.s).collect()
    }
    pub fn dot(&self, v: &[f32]) -> f32 {
        self.q.iter().zip(v).map(|(q, x)| f32::from(*q) * x).sum::<f32>() / self.s
    }
}

pub fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}
