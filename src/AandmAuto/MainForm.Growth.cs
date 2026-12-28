using System;
using System.Collections.Generic;
using System.Drawing;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace AandmAuto
{
	internal sealed partial class MainForm
	{
		private GameButton btnRune;

		private GameButton btnDestiny;

		private GameButton btnEarth;

		private GameButton btnGrowthOptions;
        private GameButton btnOrePacks;
        private GameButton btnPush;

		private string growthMode = "rune";

		private async void BtnRune_Click(object sender, EventArgs e)
		{
			if (IsTaskRunning(AssistantTaskKind.Growth)) { CancelScheduledQueue(); StopGrowth(); AddLog("已停止符文任务。", YellowColor); return; }
			if (!CanStartCreatorTask()) return;
			await StartGrowthAsync("rune");
		}

		private async void BtnDestiny_Click(object sender, EventArgs e)
		{
			if (IsTaskRunning(AssistantTaskKind.Growth)) { CancelScheduledQueue(); StopGrowth(); AddLog("已停止宿命武器任务。", YellowColor); return; }
			if (!CanStartCreatorTask()) return;
			await StartGrowthAsync("destiny");
		}

		private async void BtnEarth_Click(object sender, EventArgs e)
		{
			if (IsTaskRunning(AssistantTaskKind.Growth)) { CancelScheduledQueue(); StopGrowth(); AddLog("已停止矿区首领任务。", YellowColor); return; }
			if (!CanStartCreatorTask()) return;
            await StartGrowthAsync("miningBoss");
		}

        private async void BtnOrePacks_Click(object sender,EventArgs e)
        {
            if(IsTaskRunning(AssistantTaskKind.Growth) && growthMode=="orepacks") { CancelScheduledQueue();StopGrowth();AddLog("已停止使用矿石包。",YellowColor);return; }
            if(!CanStartCreatorTask())return;
            await StartGrowthAsync("orepacks");
        }
        private async void BtnPush_Click(object sender,EventArgs e)
        {
            if(IsTaskRunning(AssistantTaskKind.Growth)&&growthMode=="push"){CancelScheduledQueue();StopGrowth();AddLog("已停止自动推关。",YellowColor);return;}
            if(CanStartCreatorTask())await StartGrowthAsync("push");
        }

		private async Task StartGrowthAsync(string mode, bool continuousRune = true)
		{
			growthMode = mode;
			int generation = BeginTask(AssistantTaskKind.Growth);
			string description = mode == "rune" ? (continuousRune ? "符文连抽，每轮自动强化当前出战页等级最低、同级经验最少的符文" : "单轮抽取后自动强化最低等级、同级经验最少的出战符文")
				: (mode == "destiny" ? "开始宿命武器强化：选择升星期望结晶最低的武器" : mode=="orepacks" ? "开始一键使用全部低级、中级、高级矿石包，自动关闭获得窗口" : "开始自动挑战矿区首领");
            if(mode=="push")description="开始主线自动推关：三档难度，当前阵容持续重试，金币按游戏规则消耗";
			AddLog(description, BlueColor);
			try
			{
				if (lastRunning || startRequested) await StopAutomationAsync();
				if (generation != taskGeneration) return;
                string operation = mode == "miningBoss" ? "mining_boss" : mode;
                if (!await InitializeCreatorTaskAsync("start_" + operation, new { continuous = continuousRune, manualTarget = false, unattended = scheduleActive })) return;
				await TryGrowthStepAsync();
			}
			catch (Exception ex)
			{
				if (generation != taskGeneration) return;
				MarkScheduledStepForReview();
				AddLog("养成任务失败：" + ex.Message, RedColor);
				StopGrowth();
			}
		}

		private async Task TryGrowthStepAsync()
		{
			if (!IsTaskRunning(AssistantTaskKind.Growth) || taskInitializing || taskBusy || !coreReady || (DateTime.Now - taskNextAt).TotalMilliseconds < 0.0)
			{
				return;
			}
			taskBusy = true;
			int generation = taskGeneration;
			try
			{
                string operation = growthMode == "miningBoss" ? "mining_boss" : growthMode;
                string resultJson = await InvokeCreatorRawAsync(operation + "_step", null);
				if (generation != taskGeneration) return;
				if (string.IsNullOrEmpty(resultJson) || resultJson == "null")
				{
					taskNextAt = DateTime.Now.AddSeconds(2.0);
					return;
				}
				Dictionary<string, object> result = json.Deserialize<Dictionary<string, object>>(resultJson);
				if (result == null)
				{
					taskNextAt = DateTime.Now.AddSeconds(2.0);
					return;
				}
				string message = GetString(result, "message");
				bool waiting = GetBool(result, "wait");
				ReportTaskMessage(TaskWaitText(message,waiting,result), waiting);
                if(generation!=taskGeneration)return;
				if (GetBool(result, "done"))
				{
					if (GetBool(result, "error") || GetBool(result, "partial")) MarkScheduledStepForReview();
                    if(growthMode=="miningBoss")RecordTaskReview("矿区首领",message);
                    if(growthMode=="rune")RecordTaskReview("符文抽取与强化",message);
					AddLog(message, GetBool(result, "error") ? RedColor : (GetBool(result, "partial") ? YellowColor : GreenColor));
					NotifyTaskDone(growthMode == "rune" ? "符文" : (growthMode == "destiny" ? "宿命武器" : growthMode=="orepacks" ? "矿石包" : growthMode=="push" ? "自动推关" : "矿区首领"), message);
					StopGrowth();
					return;
				}
				if (!string.IsNullOrEmpty(message) && !waiting)
				{
					AddLog(message, BlueColor);
					taskWaitLogged = false;
				}
				else if (waiting && !taskWaitLogged)
				{
					taskWaitLogged = true;
					AddLog(string.IsNullOrEmpty(message) ? "等待养成数据…" : message, YellowColor);
				}
				taskNextAt = NextTaskAt(result);
			}
			catch (Exception ex)
			{
				if (generation != taskGeneration) return;
				MarkScheduledStepForReview();
				AddLog("养成任务失败：" + ex.Message, RedColor);
				StopGrowth();
			}
			finally
			{
				if (generation == taskGeneration) taskBusy = false;
			}
		}

		private void StopGrowth()
		{
			EndTask(AssistantTaskKind.Growth);
		}

		private async void BtnGrowthOptions_Click(object sender, EventArgs e)
		{
			await OpenUnifiedSettingsAsync("growth");
		}
	}
}
