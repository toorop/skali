use iced::futures::SinkExt;
use iced::futures::channel::mpsc;
use iced::futures::stream::Stream;
use iced::stream;
use skali_core::config::InstanceConfig;
use skali_core::deploy::{
    BundleSource, DeployEvent, DeployNewParams, DeployResult, DiscoveredSkaliInstance,
    adopt_skali_instance, deploy_new_instance, destroy_instance, rollback_instance,
    update_instance,
};
use skali_core::encode::HwAccelPreference;
use skali_core::ffmpeg::{DownloadProgress, FfmpegBins, download_managed_ffmpeg};
use skali_core::import::{YtdlpBin, download_managed_ytdlp};
use skali_core::updates::{AppUpdateResult, LatestReleaseInfo, download_app_update};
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
        256,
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
                tracing::error!(job_id = %job_id, error = %err, "Publish job failed");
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

#[derive(Debug, Clone)]
pub enum AppUpdateStreamEvent {
    Progress(DownloadProgress),
    Done(Result<AppUpdateResult, String>),
}

pub fn download_app_update_stream(
    release: LatestReleaseInfo,
) -> impl Stream<Item = AppUpdateStreamEvent> {
    stream::channel(
        32,
        move |mut sender: mpsc::Sender<AppUpdateStreamEvent>| async move {
            let res = download_app_update(&release, |p| {
                let _ = sender.try_send(AppUpdateStreamEvent::Progress(p));
            })
            .await
            .map_err(|e| e.to_string());
            let _ = sender.send(AppUpdateStreamEvent::Done(res)).await;
        },
    )
}

#[derive(Debug, Clone)]
pub enum DeployStreamEvent {
    Progress(DeployEvent),
    Done(Result<Box<DeployResult>, String>),
}

pub fn deploy_new_stream(
    params: DeployNewParams,
    bundle: BundleSource,
) -> impl Stream<Item = DeployStreamEvent> {
    stream::channel(
        64,
        move |mut sender: mpsc::Sender<DeployStreamEvent>| async move {
            let res = deploy_new_instance(params, bundle, |ev| {
                let _ = sender.try_send(DeployStreamEvent::Progress(ev));
            })
            .await
            .map(Box::new)
            .map_err(|e| e.to_string());
            let _ = sender.send(DeployStreamEvent::Done(res)).await;
        },
    )
}

pub fn update_instance_stream(
    api_token: String,
    instance: InstanceConfig,
    bundle: BundleSource,
) -> impl Stream<Item = DeployStreamEvent> {
    stream::channel(
        64,
        move |mut sender: mpsc::Sender<DeployStreamEvent>| async move {
            let res = update_instance(&api_token, instance, bundle, |ev| {
                let _ = sender.try_send(DeployStreamEvent::Progress(ev));
            })
            .await
            .map(Box::new)
            .map_err(|e| e.to_string());
            let _ = sender.send(DeployStreamEvent::Done(res)).await;
        },
    )
}

#[derive(Debug, Clone)]
pub enum RollbackStreamEvent {
    Progress(DeployEvent),
    Done(Result<(Box<InstanceConfig>, String), String>),
}

pub fn rollback_instance_stream(
    api_token: String,
    instance: InstanceConfig,
) -> impl Stream<Item = RollbackStreamEvent> {
    stream::channel(
        32,
        move |mut sender: mpsc::Sender<RollbackStreamEvent>| async move {
            let res = rollback_instance(&api_token, instance, |ev| {
                let _ = sender.try_send(RollbackStreamEvent::Progress(ev));
            })
            .await
            .map(|(inst, vid)| (Box::new(inst), vid))
            .map_err(|e| e.to_string());
            let _ = sender.send(RollbackStreamEvent::Done(res)).await;
        },
    )
}

#[derive(Debug, Clone)]
pub enum DestroyStreamEvent {
    Progress(DeployEvent),
    Done(Result<String, String>),
}

pub fn destroy_instance_stream(
    api_token: String,
    instance: InstanceConfig,
) -> impl Stream<Item = DestroyStreamEvent> {
    stream::channel(
        64,
        move |mut sender: mpsc::Sender<DestroyStreamEvent>| async move {
            let name = instance.name.clone();
            let res = destroy_instance(&api_token, &instance, |ev| {
                let _ = sender.try_send(DestroyStreamEvent::Progress(ev));
            })
            .await
            .map(|()| name)
            .map_err(|e| e.to_string());
            let _ = sender.send(DestroyStreamEvent::Done(res)).await;
        },
    )
}

#[derive(Debug, Clone)]
pub enum AdoptStreamEvent {
    Progress(DeployEvent),
    Done(Result<Box<InstanceConfig>, String>),
}

pub fn adopt_instance_stream(
    api_token: String,
    discovered: DiscoveredSkaliInstance,
    instance_name: Option<String>,
    existing_api_key: Option<String>,
) -> impl Stream<Item = AdoptStreamEvent> {
    stream::channel(
        32,
        move |mut sender: mpsc::Sender<AdoptStreamEvent>| async move {
            let res = adopt_skali_instance(
                &api_token,
                &discovered,
                instance_name,
                existing_api_key,
                |ev| {
                    let _ = sender.try_send(AdoptStreamEvent::Progress(ev));
                },
            )
            .await
            .map(Box::new)
            .map_err(|e| e.to_string());
            let _ = sender.send(AdoptStreamEvent::Done(res)).await;
        },
    )
}
