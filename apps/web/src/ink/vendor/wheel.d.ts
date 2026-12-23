/** The notches that magnify the picture by e^`growth`, as fingers pinching the model itself would. */
export declare function pinchNotches(growth: number): number;
/** A wheel event's notches, in positive. A browser tells a trackpad's pinch as Ctrl and 100 ln(its scale) pixels. */
export declare function wheelNotches(e: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'ctrlKey'>): number;
/** A wheel event as a drag of the picture, in CSS pixels: scrolled as a page is, across and down. */
export declare function wheelPan(e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode'>): [number, number];
