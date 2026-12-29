/** pg-boss keeps a failure in its tables only, and tries again. */
export async function logFailure(name: string, work: () => Promise<void>) {
  try {
    await work()
  } catch (error) {
    console.error(`The job ${name} failed:`, error)
    throw error
  }
}
