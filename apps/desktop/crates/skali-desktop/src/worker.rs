use iced::futures::SinkExt;
use iced::futures::channel::mpsc;
use iced::futures::stream::Stream;
use iced::stream;
use skali_core::config::InstanceConfig;
use skali_core::encode::HwAccelPreference;
use skali_core::ffmpeg::{DownloadProgress, FfmpegBins, download_managed_ffmpeg};
use skali_core::import::{YtdlpBin, download_managed_ytdlp};
use skali_core::upload::{PublishEvent, PublishJob, run_publish_job};

#[derive(Debug, Clone)]
pub enum WorkerEvent {
    Publish(PublishEvent),
    JobFinished(Box<PublishJob>),
}

/// Streams progress events for a single `PublishJob` into the Iced update loop.
pub fn run_job_stream(
    mut job: PublishJob,
    bins: FfmpegBins,
    ytdlp: Option<YtdlpBin>,
    instance: InstanceConfig,
    hw_pref: HwAccelPreference,
    concurrency: usize,
) -> impl Stream<Item = WorkerEvent> {
    stream::channel(
        64,
        move |mut sender: mpsc::Sender<WorkerEvent>| async move {
            let job_id = job.id.clone();
            let res = run_publish_job(
                &mut job,
                &bins,
                ytdlp.as_ref(),
                &instance,
                hw_pref,
                concurrency,
                |ev| {
                    let _ = sender.try_send(WorkerEvent::Publish(ev));
                },
            )
            .await;

            if let Err(err) = res {
                job.status = skali_core::upload::JobStatus::Failed;
                job.last_error = Some(err.to_string());
                let _ = sender
                    .send(WorkerEvent::Publish(PublishEvent::Failed {
                        job_id,
                        error: err.to_string(),
                    }))
                    .await;
            }
            let _ = sender.send(WorkerEvent::JobFinished(Box::new(job))).await;
        },
    )
}

#[derive(Debug, Clone)]
pub enum FfmpegDownloadEvent {
    Progress(DownloadProgress),
    Done(Result<FfmpegBins, String>),
}

pub fn download_ffmpeg_stream() -> impl Stream<Item = FfmpegDownloadEvent> {
    stream::channel(
        32,
        move |mut sender: mpsc::Sender<FfmpegDownloadEvent>| async move {
            let res = download_managed_ffmpeg(|p| {
                let _ = sender.try_send(FfmpegDownloadEvent::Progress(p));
            })
            .await
            .map_err(|e| e.to_string());
            let _ = sender.send(FfmpegDownloadEvent::Done(res)).await;
        },
    )
}

#[derive(Debug, Clone)]
pub enum YtdlpDownloadEvent {
    Progress(DownloadProgress),
    Done(Result<YtdlpBin, String>),
}

pub fn download_ytdlp_stream() -> impl Stream<Item = YtdlpDownloadEvent> {
    stream::channel(
        32,
        move |mut sender: mpsc::Sender<YtdlpDownloadEvent>| async move {
            let res = download_managed_ytdlp(|p| {
                let _ = sender.try_send(YtdlpDownloadEvent::Progress(p));
            })
            .await
            .map_err(|e| e.to_string());
            let _ = sender.send(YtdlpDownloadEvent::Done(res)).await;
        },
    )
}
