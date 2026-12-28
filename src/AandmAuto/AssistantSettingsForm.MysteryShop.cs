using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace AandmAuto
{
    internal sealed partial class AssistantSettingsForm
    {
        private CheckedListBox mysteryProductList;

        internal void BindMysteryShop(HashSet<string> chosen)
        {
            for (int i = 0; i < mysteryProductList.Items.Count; i++)
            {
                var category = (MysteryShopCategory)mysteryProductList.Items[i];
                mysteryProductList.SetItemChecked(i, category.IsSelected(chosen));
            }
        }

        internal HashSet<string> SelectedMysteryProducts()
        {
            var selected = new HashSet<string>();
            foreach (MysteryShopCategory category in mysteryProductList.CheckedItems)
                selected.UnionWith(category.ProductKeys);
            return selected;
        }

        private void AddRefreshLimit(Panel panel)
        {
            const string key = "mysteryRefreshLimit", label = "单次刷新上限（血钻）";
            const int x = 12;
            panel.Controls.Add(new SmoothLabel {
                Text = label, Location = new Point(x, 65), Size = new Size(180, 32),
                TextAlign = ContentAlignment.MiddleLeft, ForeColor = BodyText, BackColor = Color.Transparent
            });
            int value = Clamp(GetNum(key, 0), 0, 1000000000);
            var budget = new GameNumber {
                Name = key, Minimum = 0, Maximum = 1000000000, Value = value,
                Location = new Point(x + 181, 65), Size = new Size(135, 32)
            };
            budget.ValueChanged += delegate { numbers[key] = budget.Value; UpdateShopSummary(mysteryProductList.CheckedItems.Count); };
            panel.Controls.Add(budget);
            int i = 0;
            foreach (int limit in new[] { 0, 50, 100, 150, 200 })
            {
                int price = limit;
                var preset = ShopButton(panel, "ShopLimit" + price, price == 0 ? "不刷新" : price.ToString(),
                    345 + i++ * 87, 62, 79, GameButtonSkin.Stone);
                preset.Click += delegate { budget.Value = price; };
            }
        }

        internal string ShopModeRequested { get; private set; }
        private SmoothLabel shopSummary;
        private GameButton shopBuy;
        private GameCheckBox shopEnabled;

        private void UpdateShopSummary(int count)
        {
            if (shopSummary == null || shopBuy == null) return;
            int refresh = GetNum("mysteryRefreshLimit", 0);
            shopBuy.Enabled = count > 0;
            shopSummary.Text = "已选 " + count + " 类  ·  " + (shopEnabled.Checked ? "已加入日常" : "未加入日常") + "  ·  " +
                (count == 0 ? "请勾选商品，空清单不会刷新" : "按勾选购买，不限总额  ·  " +
                (refresh >= 50 ? "每次刷新最多 " + refresh + " 钻" : "仅买当前货架"));
        }

        private GameButton ShopButton(Panel page, string name, string title, int x, int y, int width, GameButtonSkin skin)
        {
            var button = new GameButton { Name = name, Text = title, Location = new Point(x,y),
                Size = new Size(width,38), Skin = skin, Font = UiTheme.GameFont(9f, FontStyle.Bold) };
            page.Controls.Add(button);
            return button;
        }

        private void SaveAndRunShop(string mode)
        {
            if (ScheduleTouched && !CommitSchedulePlan()) return;
            SyncScheduleSwitches();
            ShopModeRequested = mode;
            DialogResult = DialogResult.OK;
            Close();
        }

        private void BuildMysteryShopPage(Panel panel)
        {
            shopEnabled = OptionCheck(panel, "dailyMysteryShop", "加入一键日常和定时日常", 12, 10, 330, false);
            shopEnabled.Name = "DailyMysteryShopCheck";
            shopEnabled.Tag = "shop";
            dailyChecks["dailyMysteryShop"] = shopEnabled;
            AddRefreshLimit(panel);
            panel.Controls.Add(new SmoothLabel {
                Text = "刷新从 50 钻起，每次加 50。设为 100 时可刷 50、100 两次，下一次 150 就停。",
                Location = new Point(12, 97), Size = new Size(774, 30),
                TextAlign = ContentAlignment.MiddleLeft, ForeColor = MutedText, BackColor = Color.Transparent
            });
            panel.Controls.Add(SectionTitle("选择商品", 8, 140));
            mysteryProductList = new GlassCheckedListBox {
                Name = "MysteryProducts", Location = new Point(12, 184), Size = new Size(760, 178),
                Font = UiTheme.GameFont(9f), IntegralHeight = false, CheckOnClick = true,
                MultiColumn = true, ColumnWidth = 245,
                BackColor = UiTheme.Palette.InsetColor, ForeColor = BodyText, BorderStyle = BorderStyle.FixedSingle
            };
            foreach (var category in MysteryShopCategory.All)
                mysteryProductList.Items.Add(category, false);
            panel.Controls.Add(mysteryProductList);
            var keys = ShopButton(panel, "ShopKeys", "只选钥匙", 385, 137, 120, GameButtonSkin.Stone);
            var stone = ShopButton(panel, "ShopStone", "只选神秘之石", 515, 137, 145, GameButtonSkin.Stone);
            var clear = ShopButton(panel, "ShopClear", "清空", 670, 137, 102, GameButtonSkin.Stone);
            keys.Click += delegate { BindMysteryShop(new HashSet<string>{"2:38","2:39","2:40","1:10000048"}); };
            stone.Click += delegate { BindMysteryShop(new HashSet<string>{"1:10000031"}); };
            clear.Click += delegate { BindMysteryShop(new HashSet<string>()); };
            shopSummary = new SmoothLabel { Name = "ShopSummary", Location = new Point(12, 366), Size = new Size(775, 36),
                TextAlign = ContentAlignment.MiddleLeft, ForeColor = BodyText, BackColor = Color.Transparent };
            panel.Controls.Add(shopSummary);
            var preview = ShopButton(panel, "ShopPreview", "保存并查看货架", 12, 414, 185, GameButtonSkin.Stone);
            shopBuy = ShopButton(panel, "ShopBuy", "保存并开始采购", 207, 414, 185, GameButtonSkin.Green);
            preview.Click += delegate { SaveAndRunShop("preview"); };
            shopBuy.Click += delegate { if (shopBuy.Enabled) SaveAndRunShop("buy"); };
            panel.Controls.Add(new SmoothLabel {
                Text = "查看免费。采购只跑商店，结果见任务记录。\n每页都会购买所选商品，可能耗尽血钻。",
                Location = new Point(406, 403), Size = new Size(390, 60), Font = UiTheme.GameFont(8.25f),
                TextAlign = ContentAlignment.MiddleLeft, ForeColor = MutedText, BackColor = Color.Transparent
            });
            shopEnabled.CheckedChanged += delegate { UpdateShopSummary(mysteryProductList.CheckedItems.Count); };
            mysteryProductList.ItemCheck += delegate(object sender, ItemCheckEventArgs e) {
                int delta = (e.NewValue == CheckState.Checked ? 1 : 0) - (e.CurrentValue == CheckState.Checked ? 1 : 0);
                UpdateShopSummary(mysteryProductList.CheckedItems.Count + delta);
            };
            UpdateShopSummary(0);
        }
    }
}
