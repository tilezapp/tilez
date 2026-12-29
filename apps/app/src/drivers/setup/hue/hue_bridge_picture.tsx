import type { ReactNode } from 'react';

/** The square Hue bridge from above, its link button marked (HU-24). */
export function HueBridgePicture() : ReactNode {
    return (
        <svg width="132" height="132" viewBox="0 0 132 132">
            <rect x="10" y="10" width="112" height="112" rx="26" fill="#f4f4f5" stroke="#a1a1aa" strokeWidth="2" />
            <circle cx="66" cy="66" r="30" fill="none" stroke="#7bcb55" strokeWidth="3" opacity="0.5">
                <animate attributeName="r" values="22;34;22" dur="1.8s" repeatCount="indefinite" />
                <animate attributeName="opacity" values="0.8;0;0.8" dur="1.8s" repeatCount="indefinite" />
            </circle>
            <circle cx="66" cy="66" r="20" fill="#e4e4e7" stroke="#71717a" strokeWidth="2" />
            <circle cx="66" cy="66" r="7" fill="#7bcb55" />
        </svg>
    );
}
