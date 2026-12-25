using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Shapes;

namespace Nimbus;

/// <summary>Something that opens and closes downwards.</summary>
public sealed class Fold : Decorator
{
    private static readonly DependencyProperty PartProperty = DependencyProperty.Register("Part", typeof(double), typeof(Fold), new FrameworkPropertyMetadata(0.0, FrameworkPropertyMetadataOptions.AffectsMeasure));
    public Fold() => (ClipToBounds, Visibility) = (true, Visibility.Collapsed);
    public bool IsOpen { get; private set; }

    public void Open(bool on, int ms = 340)
    {
        if (IsOpen == on) return;
        IsOpen = on;
        if (on) Visibility = Visibility.Visible;
        if (!Opening.On)
        {
            BeginAnimation(PartProperty, null);
            BeginAnimation(OpacityProperty, null);
            SetValue(PartProperty, on ? 1.0 : 0.0);
            if (!on) Visibility = Visibility.Collapsed;
            return;
        }
        var part = Opening.To(on ? 1 : 0, ms);
        part.Completed += (_, _) => { if (!IsOpen) Visibility = Visibility.Collapsed; };
        BeginAnimation(PartProperty, part);
        BeginAnimation(OpacityProperty, on ? Opening.To(1, 260, 90) : Opening.To(0, 110));
    }
    protected override Size MeasureOverride(Size room)
    {
        if (Child == null) return default;
        Child.Measure(new(room.Width, double.PositiveInfinity));
        return new(Child.DesiredSize.Width, Child.DesiredSize.Height * (double)GetValue(PartProperty));
    }
    protected override Size ArrangeOverride(Size room)
    {
        Child?.Arrange(new(0, 0, room.Width, Child.DesiredSize.Height));
        return room;
    }
}

/// <summary>
/// The first page: the logo waits in the middle, then the rest opens under it, which takes the logo to its place. Between the steps only
/// what differs comes and goes. With animations off in Windows' settings all of it is there at once.
/// </summary>
public static class Opening
{
    internal static bool On => SystemParameters.ClientAreaAnimation;
    private static readonly QuarticEase Settles = Eased();
    private static QuarticEase Eased() { var e = new QuarticEase { EasingMode = EasingMode.EaseOut }; e.Freeze(); return e; }
    internal static DoubleAnimation To(double to, int ms, int after = 0) => new(to, TimeSpan.FromMilliseconds(ms)) { EasingFunction = Settles, BeginTime = TimeSpan.FromMilliseconds(after) };

    // What an element was last told: an animation that ends later than that changes nothing.
    private static readonly DependencyProperty TurnProperty = DependencyProperty.RegisterAttached("Turn", typeof(int), typeof(Opening));
    private static int Next(DependencyObject of) { var n = (int)of.GetValue(TurnProperty) + 1; of.SetValue(TurnProperty, n); return n; }

    /// <summary>There or not, at once.</summary>
    public static void Now(FrameworkElement page, bool on)
    {
        Next(page);
        page.BeginAnimation(UIElement.OpacityProperty, null);
        if (page.RenderTransform is TranslateTransform) page.RenderTransform = null;
        page.IsHitTestVisible = true;
        page.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
    }
    /// <summary>The next page comes up a little, and the one before is out of its way.</summary>
    public static void Swap(FrameworkElement? from, FrameworkElement to)
    {
        if (from == null || from == to || !On) { if (from != null && from != to) Now(from, false); Now(to, true); return; }
        Now(to, true);
        var (goes, comes) = (Next(from), Next(to));
        from.IsHitTestVisible = false;
        var gone = To(0, 130);
        gone.Completed += (_, _) => { if ((int)from.GetValue(TurnProperty) == goes) Now(from, false); };
        from.BeginAnimation(UIElement.OpacityProperty, gone);
        var up = new TranslateTransform(0, 24);
        to.RenderTransform = up;
        to.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(300)) { BeginTime = TimeSpan.FromMilliseconds(90), FillBehavior = FillBehavior.HoldEnd });
        // Until its turn it isn't there: the wait itself shows it as it was otherwise.
        to.Opacity = 0;
        var there = To(0, 440, 60);
        there.Completed += (_, _) => { if ((int)to.GetValue(TurnProperty) != comes) return; to.Opacity = 1; Now(to, true); };
        up.BeginAnimation(TranslateTransform.YProperty, there);
    }

    /// <summary>Other words: the old ones are gone when the new ones come.</summary>
    public static void Turn(FrameworkElement words, bool seen, Action change)
    {
        var turn = Next(words);
        if (!seen || !On) { words.BeginAnimation(UIElement.OpacityProperty, null); change(); return; }
        var gone = To(0, 100);
        gone.Completed += (_, _) =>
        {
            if ((int)words.GetValue(TurnProperty) != turn) return;
            change();
            var up = new TranslateTransform(0, 8);
            words.RenderTransform = up;
            words.BeginAnimation(UIElement.OpacityProperty, To(1, 260));
            up.BeginAnimation(TranslateTransform.YProperty, To(0, 300));
        };
        words.BeginAnimation(UIElement.OpacityProperty, gone);
    }

    /// <summary>Something that takes a while: only then there's a spinner.</summary>
    public static void Waiting(FrameworkElement spinner, bool on)
    {
        spinner.BeginAnimation(UIElement.OpacityProperty, null);
        spinner.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
        if (on) spinner.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 0.8, TimeSpan.FromMilliseconds(On ? 400 : 1)) { BeginTime = TimeSpan.FromMilliseconds(1200) });
    }

    /// <summary>The page's main button. While something is on its way it's a small one with a ring, in the same place; then it says these words.</summary>
    public static void Busy(Button b, bool on, string words = "")
    {
        if (!On) { b.Content = on ? "One moment…" : words; return; }
        if (on)
        {
            b.Tag = b.Padding;
            var from = b.ActualWidth;
            (b.MinWidth, b.Padding, b.Content) = (0, default, Ring());
            AutomationProperties.SetName(b, "One moment…");
            b.BeginAnimation(FrameworkElement.WidthProperty, new DoubleAnimation(from, b.ActualHeight, TimeSpan.FromMilliseconds(320)) { EasingFunction = Settles });
            return;
        }
        if (b.Tag is not Thickness room) { b.Content = words; return; }
        var now = b.ActualWidth;
        b.Tag = null;
        b.BeginAnimation(FrameworkElement.WidthProperty, null);
        b.ClearValue(FrameworkElement.MinWidthProperty);
        b.ClearValue(AutomationProperties.NameProperty);
        var text = new TextBlock { Text = words };
        (b.Padding, b.Content) = (room, words);
        if (b.HorizontalAlignment != HorizontalAlignment.Stretch) b.Measure(new(double.PositiveInfinity, double.PositiveInfinity));
        var wide = b.HorizontalAlignment == HorizontalAlignment.Stretch ? ((FrameworkElement)b.Parent).ActualWidth : b.DesiredSize.Width - b.Margin.Left - b.Margin.Right;
        if (wide <= now) return;
        (b.Padding, b.Content) = (default, text);
        text.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(200)));
        var back = new DoubleAnimation(now, wide, TimeSpan.FromMilliseconds(320)) { EasingFunction = Settles };
        back.Completed += (_, _) =>
        {
            // It's busy again already, or says something else.
            if (b.Content != text) return;
            b.BeginAnimation(FrameworkElement.WidthProperty, null);
            (b.Padding, b.Content) = (room, words);
        };
        b.BeginAnimation(FrameworkElement.WidthProperty, back);
    }
    private static Path Ring()
    {
        var turn = new RotateTransform(0, 8, 8);
        var arc = new PathGeometry([new PathFigure(new(8, 1), [new ArcSegment(new(1, 8), new(7, 7), 0, true, SweepDirection.Clockwise, true)], false)]);
        var ring = new Path { Data = arc, Width = 16, Height = 16, StrokeThickness = 2, StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round, RenderTransform = turn };
        ring.SetBinding(Shape.StrokeProperty, new System.Windows.Data.Binding { Path = new(TextBlock.ForegroundProperty), RelativeSource = new(System.Windows.Data.RelativeSourceMode.Self) });
        turn.BeginAnimation(RotateTransform.AngleProperty, new DoubleAnimation(0, 360, TimeSpan.FromMilliseconds(800)) { RepeatBehavior = RepeatBehavior.Forever });
        return ring;
    }
}
