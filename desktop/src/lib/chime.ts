import approvalUrl from "../../../assets/ApprovalSoundeffect.mp3";
import finishedUrl from "../../../assets/PromptFinishedSoundeffect.mp3";

const players = new Map<string, HTMLAudioElement>();

function player(url: string): HTMLAudioElement | null {
  try {
    let audio = players.get(url);
    if (!audio) {
      audio = new Audio(url);
      audio.preload = "auto";
      players.set(url, audio);
    }
    return audio;
  } catch {
    return null;
  }
}

function play(url: string): void {
  const audio = player(url);
  if (!audio) return;
  try {
    audio.currentTime = 0;
    const result = audio.play();
    if (result && typeof result.catch === "function") result.catch(() => undefined);
  } catch {
    return;
  }
}

export function unlockAudio(): void {
  for (const url of [approvalUrl, finishedUrl]) player(url)?.load();
}

export function playApproval(): void {
  play(approvalUrl);
}

export function playPromptFinished(): void {
  play(finishedUrl);
}
