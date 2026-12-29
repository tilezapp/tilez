/** A port another program holds: say which setting moves it. */
export async function inUse<T>(listening: Promise<T>, port: number, setting: string) : Promise<T> {
    try {
        return await listening;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
            throw new Error(`port ${port} is in use by another program; choose another with ${setting}`);
        }

        throw error;
    }
}
