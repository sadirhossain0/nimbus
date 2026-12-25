using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;

namespace Nimbus;

/// <summary>A picture on its way between its place among the others and a page of its own, over both.
/// It's drawn in one go, so nothing is laid out again while it moves. Windows' own switch for animations turns it off.</summary>
public sealed class Flight : FrameworkElement
{
    private static readonly DependencyProperty PartProperty = DependencyProperty.Register("Part", typeof(double), typeof(Flight), new FrameworkPropertyMetadata(0.0, FrameworkPropertyMetadataOptions.AffectsRender));
    private ImageBrush? picture;
    private Rect from;
    private Func<Rect?>? to;
    private (double Start, double End) round;
    private bool black;
    private Action? then;
    private int turn;

    public Flight() { IsHitTestVisible = false; Visibility = Visibility.Collapsed; }

    /// <summary>`black`: it leaves a black page, which fades. `done` runs when it's there, also when something else comes in between.</summary>
    public void Go(BitmapSource image, Rect start, Func<Rect?> end, (double, double) corners, bool leaves, Action done)
    {
        Land();
        // What doesn't fit its shape is cut off, less and less.
        picture = new(image) { Stretch = Stretch.UniformToFill };
        (from, to, round, black, then) = (start, end, corners, leaves, done);
        Visibility = Visibility.Visible;
        var mine = ++turn;
        var a = new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(340)) { EasingFunction = new QuarticEase { EasingMode = EasingMode.EaseOut } };
        a.Completed += (_, _) => { if (mine == turn) Land(); };
        BeginAnimation(PartProperty, a);
    }
    /// <summary>It's there at once.</summary>
    public void Land()
    {
        turn++;
        BeginAnimation(PartProperty, null);
        Visibility = Visibility.Collapsed;
        (picture, to) = (null, null);
        var done = then;
        then = null;
        done?.Invoke();
    }

    protected override void OnRender(DrawingContext d)
    {
        if (picture == null) return;
        var part = (double)GetValue(PartProperty);
        if (black)
        {
            d.PushOpacity(Math.Max(0, 1 - part * 1.4));
            d.DrawRectangle(Brushes.Black, null, new(RenderSize));
            d.Pop();
        }
        // Not laid out yet: it's still where it was.
        var end = to?.Invoke() ?? from;
        double At(double a, double b) => a + (b - a) * part;
        var r = At(round.Start, round.End);
        d.DrawRoundedRectangle(picture, null, new(At(from.X, end.X), At(from.Y, end.Y), At(from.Width, end.Width), At(from.Height, end.Height)), r, r);
    }

    /// <summary>All of a picture, as large as it fits in there.</summary>
    public static Rect Fitting(BitmapSource image, Rect room)
    {
        var k = Math.Min(room.Width / image.PixelWidth, room.Height / image.PixelHeight);
        var (w, h) = (image.PixelWidth * k, image.PixelHeight * k);
        return new(room.X + (room.Width - w) / 2, room.Y + (room.Height - h) / 2, w, h);
    }
    /// <summary>Where something is in there. Null: mostly scrolled away, or not laid out.</summary>
    public static Rect? Place(FrameworkElement what, Visual all)
    {
        if (!what.IsVisible || what.ActualWidth < 1 || what.ActualHeight < 1 || !what.IsDescendantOf(all)) return null;
        var r = what.TransformToAncestor(all).TransformBounds(new(what.RenderSize));
        var seen = r;
        for (DependencyObject? up = what; up != null && up != all; up = VisualTreeHelper.GetParent(up))
            if (up is ScrollViewer s) seen.Intersect(s.TransformToAncestor(all).TransformBounds(new(s.RenderSize)));
        return seen.IsEmpty || seen.Width * seen.Height < r.Width * r.Height * 0.6 ? null : r;
    }
    /// <summary>The one that's under the mouse, if there's more than one of the same.</summary>
    public static T? Pick<T>(IEnumerable<T> all, Visual inside) where T : FrameworkElement
    {
        var there = all.Where(x => Place(x, inside) != null).ToList();
        return there.FirstOrDefault(x => new Rect(x.RenderSize).Contains(Mouse.GetPosition(x))) ?? there.FirstOrDefault();
    }
}
