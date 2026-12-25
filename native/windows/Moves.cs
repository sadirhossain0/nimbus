using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Shapes;

namespace Nimbus;

/// <summary>Small answers to what's pointed at, reached with the keyboard or pressed. Windows' own switch for animations ("Animation effects") turns them all off.
/// Only places, turns and sizes are animated, which the graphics card does by itself.</summary>
public static class Moves
{
    private const string Accent = "AccentFillColorDefaultBrush";
    private static readonly FontFamily Icons = new("Segoe Fluent Icons, Segoe MDL2 Assets");
    private static bool On => SystemParameters.ClientAreaAnimation;
    private static readonly CubicEase Out = Eased();
    private static CubicEase Eased() { var e = new CubicEase { EasingMode = EasingMode.EaseOut }; e.Freeze(); return e; }
    private static void To(IAnimatable what, DependencyProperty p, double to, int ms, int after = 0) =>
        what.BeginAnimation(p, new DoubleAnimation(to, TimeSpan.FromMilliseconds(On ? ms : 0)) { EasingFunction = Out, BeginTime = TimeSpan.FromMilliseconds(On ? after : 0) });

    /// <summary>Told when the mouse comes and goes, or the keyboard.</summary>
    public static void Pointed(this Button b, Action<bool> says)
    {
        static bool Keys() => InputManager.Current.MostRecentInputDevice is KeyboardDevice;
        b.MouseEnter += (_, _) => says(true);
        b.MouseLeave += (_, _) => says(b.IsKeyboardFocused && Keys());
        b.GotKeyboardFocus += (_, _) => { if (Keys()) says(true); };
        b.LostKeyboardFocus += (_, _) => says(b.IsMouseOver);
    }

    /// <summary>Letters that roll over, one after the other.</summary>
    public static (UIElement Words, Action<bool> Go) Roll(string words, Func<string, TextBlock> made)
    {
        var line = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        List<TranslateTransform> all = [];
        const double High = 26;
        foreach (var c in words)
        {
            // Not cut off at the sides: some letters lean out.
            var g = new Grid();
            foreach (var at in new[] { 0, High })
            {
                var t = made(c == ' ' ? "\u00A0" : c.ToString());
                var m = new TranslateTransform();
                all.Add(m);
                t.RenderTransform = new TransformGroup { Children = { new TranslateTransform(0, at), m } };
                g.Children.Add(t);
            }
            line.Children.Add(g);
        }
        line.ClipToBounds = true;
        return (line, on => { for (var i = 0; i < all.Count; i++) To(all[i], TranslateTransform.YProperty, on ? -High : 0, 260, i / 2 * 16); });
    }
    /// <summary>An arrow that leaves while the next one comes.</summary>
    public static (UIElement Arrow, Action<bool> Go) Relay(double size)
    {
        var g = new Grid { ClipToBounds = true, VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center };
        var m = new TranslateTransform();
        var far = size * 1.6;
        foreach (var at in new[] { 0, -far })
        {
            var i = new TextBlock { Text = "\uE72A", FontFamily = Icons, FontSize = size };
            i.RenderTransform = new TransformGroup { Children = { new TranslateTransform(at, 0), m } };
            g.Children.Add(i);
        }
        return (g, on => To(m, TranslateTransform.XProperty, on ? far : 0, 260));
    }
    /// <summary>A line drawn around what's in a button, out to the button's own edge.</summary>
    public static UIElement Traced(Button b, UIElement inside, Thickness room)
    {
        var line = new Rectangle { RadiusX = 4, RadiusY = 4, StrokeThickness = 2, Margin = new(-room.Left, -room.Top, -room.Right, -room.Bottom), IsHitTestVisible = false, Opacity = 0 };
        line.SetResourceReference(Shape.StrokeProperty, Accent);
        b.Pointed(on =>
        {
            // In strokes' widths, which is how dashes are counted.
            var round = Math.Max(1, (line.ActualWidth + line.ActualHeight) * 2 / line.StrokeThickness);
            line.StrokeDashArray = [round, round];
            if (on) { line.BeginAnimation(Shape.StrokeDashOffsetProperty, null); line.StrokeDashOffset = round; line.Opacity = 1; }
            To(line, Shape.StrokeDashOffsetProperty, on ? 0 : round, on ? 340 : 200);
        });
        return new Grid { Children = { inside, line } };
    }
    /// <summary>Corners that open around a line, or a line under a name; made the first time it's pointed at, as there are many of them.</summary>
    public static void Brackets(Border around, bool on)
    {
        if (around.Tag is not Grid all)
        {
            if (!on || around.Child is not UIElement child) return;
            all = new Grid { Margin = new(-around.Padding.Left, -around.Padding.Top, -around.Padding.Right, -around.Padding.Bottom), IsHitTestVisible = false, Opacity = 0 };
            foreach (var (h, v) in new[] { (0, 0), (1, 0), (0, 1), (1, 1) })
            {
                var c = new Border
                {
                    Width = 11, Height = 11, BorderThickness = new(h == 0 ? 2 : 0, v == 0 ? 2 : 0, h == 1 ? 2 : 0, v == 1 ? 2 : 0),
                    HorizontalAlignment = h == 0 ? HorizontalAlignment.Left : HorizontalAlignment.Right, VerticalAlignment = v == 0 ? VerticalAlignment.Top : VerticalAlignment.Bottom,
                    RenderTransformOrigin = new(h, v), RenderTransform = new ScaleTransform(0.2, 0.2)
                };
                c.SetResourceReference(Border.BorderBrushProperty, Accent);
                all.Children.Add(c);
            }
            around.Child = null;
            around.Child = new Grid { Children = { child, all } };
            around.Tag = all;
        }
        To(all, UIElement.OpacityProperty, on ? 1 : 0, 140);
        foreach (var c in all.Children.OfType<Border>()) foreach (var p in new[] { ScaleTransform.ScaleXProperty, ScaleTransform.ScaleYProperty }) To((ScaleTransform)c.RenderTransform, p, on ? 1 : 0.2, 170);
    }
    /// <summary>A line drawn under a name, as with a pen.</summary>
    public static void Pen(Border line, bool on)
    {
        if (line.RenderTransform is not ScaleTransform { IsFrozen: false }) line.RenderTransform = new ScaleTransform(0, 1);
        To((ScaleTransform)line.RenderTransform, ScaleTransform.ScaleXProperty, on ? 1 : 0, 260);
    }
    /// <summary>Up, a little larger and a little aslant.</summary>
    public static void Lift(Button b)
    {
        b.RenderTransformOrigin = new(0.5, 0.5);
        if (b.RenderTransform is not TransformGroup { IsFrozen: false }) b.RenderTransform = new TransformGroup { Children = { new ScaleTransform(), new RotateTransform(), new TranslateTransform() } };
        b.Pointed(on => Up(b, on));
    }
    public static void Up(Button b, bool on)
    {
        var all = ((TransformGroup)b.RenderTransform).Children;
        Panel.SetZIndex(b, on ? 1 : 0);
        To(all[0], ScaleTransform.ScaleXProperty, on ? 1.03 : 1, 180);
        To(all[0], ScaleTransform.ScaleYProperty, on ? 1.03 : 1, 180);
        To(all[1], RotateTransform.AngleProperty, on ? -1 : 0, 180);
        To(all[2], TranslateTransform.YProperty, on ? -4 : 0, 180);
    }
    /// <summary>A plus: a quarter turn when pointed at, and a cross while what it opened is there.</summary>
    public static Button Plus(string words, Func<Task> act)
    {
        var icon = new TextBlock { Text = "\uE710", FontFamily = Icons, FontSize = 12, Margin = new(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center };
        var b = new Button { Content = new StackPanel { Orientation = Orientation.Horizontal, Children = { icon, new TextBlock { Text = words } } } };
        System.Windows.Automation.AutomationProperties.SetName(b, words);
        Turns(b, icon, act);
        return b;
    }
    public static void Turns(Button b, TextBlock icon, Func<Task> act)
    {
        var t = new RotateTransform();
        (icon.RenderTransform, icon.RenderTransformOrigin) = (t, new(0.5, 0.5));
        // Around the middle of the sign, not of the room beside it.
        b.Pointed(on => To(t, RotateTransform.AngleProperty, on ? 90 : 0, 220));
        b.Click += async (_, _) =>
        {
            To(t, RotateTransform.AngleProperty, 135, 220);
            try { await act(); } finally { To(t, RotateTransform.AngleProperty, b.IsMouseOver ? 90 : 0, 220); }
        };
    }
    /// <summary>The mark of the open place slides over from the one before, and the place's icon hops.</summary>
    public static void Slide(FrameworkElement pill, FrameworkElement mark, FrameworkElement icon, double far)
    {
        if (!On) return;
        var (s, t, up) = (new ScaleTransform(), new TranslateTransform(), new TranslateTransform());
        (pill.RenderTransform, mark.RenderTransform, mark.RenderTransformOrigin, icon.RenderTransform) = (t, new TransformGroup { Children = { s, t } }, new(0.5, 0.5), up);
        var time = TimeSpan.FromMilliseconds(260);
        t.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(far, 0, time) { EasingFunction = Out });
        // Longer while it goes.
        s.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1, 1.7, time / 2) { AutoReverse = true, EasingFunction = Out });
        up.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(0, -4, time / 2) { AutoReverse = true, EasingFunction = Out });
    }
    /// <summary>How far something is goes on evenly from where it was.</summary>
    public static readonly DependencyProperty PartProperty = DependencyProperty.RegisterAttached("Part", typeof(double), typeof(Moves), new PropertyMetadata(0.0, (o, e) =>
    {
        var bar = (ProgressBar)o;
        var (from, to) = (bar.Value, (double)e.NewValue);
        bar.BeginAnimation(System.Windows.Controls.Primitives.RangeBase.ValueProperty, On && to > from ? new DoubleAnimation(to, TimeSpan.FromMilliseconds(220)) : new DoubleAnimation(to, TimeSpan.Zero));
    }));
    public static double GetPart(DependencyObject o) => (double)o.GetValue(PartProperty);
    public static void SetPart(DependencyObject o, double v) => o.SetValue(PartProperty, v);
    /// <summary>It's all in Telegram: a tick comes where it could be stopped.</summary>
    public static void Sent(FrameworkElement tick)
    {
        if (!On) return;
        var (s, t) = (new ScaleTransform(), new TranslateTransform());
        (tick.RenderTransform, tick.RenderTransformOrigin) = (new TransformGroup { Children = { s, t } }, new(0.5, 0.5));
        var back = new BackEase { Amplitude = 0.6, EasingMode = EasingMode.EaseOut };
        var time = TimeSpan.FromMilliseconds(420);
        foreach (var p in new[] { ScaleTransform.ScaleXProperty, ScaleTransform.ScaleYProperty }) s.BeginAnimation(p, new DoubleAnimation(0.4, 1, time) { EasingFunction = back });
        t.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(12, 0, time) { EasingFunction = back });
        tick.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(160)));
    }

    /// <summary>Every box that's ticked fills from its middle.</summary>
    public static void Boxes() => EventManager.RegisterClassHandler(typeof(CheckBox), System.Windows.Controls.Primitives.ToggleButton.CheckedEvent, new RoutedEventHandler((o, _) =>
    {
        // Not when a page shows what was ticked before: only for a press.
        if (!On || o is not CheckBox { IsLoaded: true } c || !(c.IsMouseOver || c.IsKeyboardFocused)) return;
        var box = Square(c);
        if (box == null) return;
        var s = new ScaleTransform();
        (box.RenderTransform, box.RenderTransformOrigin) = (s, new(0.5, 0.5));
        foreach (var p in new[] { ScaleTransform.ScaleXProperty, ScaleTransform.ScaleYProperty }) s.BeginAnimation(p, new DoubleAnimation(0.2, 1, TimeSpan.FromMilliseconds(200)) { EasingFunction = Out });
    }));
    /// <summary>The square of Windows' own box, whatever it's called in this version of it.</summary>
    private static FrameworkElement? Square(DependencyObject from)
    {
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(from); i++)
        {
            var x = VisualTreeHelper.GetChild(from, i);
            if (x is Border { ActualWidth: > 10 and < 28 } b && Math.Abs(b.ActualWidth - b.ActualHeight) < 2) return b;
            if (Square(x) is { } found) return found;
        }
        return null;
    }
    /// <summary>What has this name inside it.</summary>
    public static T? Named<T>(DependencyObject from, string name) where T : FrameworkElement
    {
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(from); i++)
        {
            var x = VisualTreeHelper.GetChild(from, i);
            if (x is T t && t.Name == name) return t;
            if (Named<T>(x, name) is { } found) return found;
        }
        return null;
    }
}
