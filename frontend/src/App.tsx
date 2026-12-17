import { Layout } from './components/Layout'
import { SeatingProvider, useSeating } from './context/SeatingContext'
import { DashboardPage } from './pages/DashboardPage'
import { ExportPage } from './pages/ExportPage'
import { GuestManagementPage } from './pages/GuestManagementPage'
import { OptimizationResultsPage } from './pages/OptimizationResultsPage'
import { RsvpReoptimizationPage } from './pages/RsvpReoptimizationPage'
import { SeatingChartPage } from './pages/SeatingChartPage'
import { VenueConfigPage } from './pages/VenueConfigPage'

function PageRouter() {
  const { activePage } = useSeating()

  switch (activePage) {
    case 'dashboard':
      return <DashboardPage />
    case 'venue':
      return <VenueConfigPage />
    case 'guests':
      return <GuestManagementPage />
    case 'chart':
      return <SeatingChartPage />
    case 'results':
      return <OptimizationResultsPage />
    case 'rsvp':
      return <RsvpReoptimizationPage />
    case 'export':
      return <ExportPage />
  }
}

export function App() {
  return (
    <SeatingProvider>
      <Layout>
        <PageRouter />
      </Layout>
    </SeatingProvider>
  )
}

export default App
