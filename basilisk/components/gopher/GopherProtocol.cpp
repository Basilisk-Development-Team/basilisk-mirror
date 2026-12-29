/*

This code is issued under a disjunctive tri-license giving you the choice of
one of the three following sets of free software/open source licensing terms:

    * Mozilla Public License, version 1.1
    * GNU General Public License, version 2.0
    * GNU Lesser General Public License, version 2.1

For users under the Mozilla Public License:

The contents of this file are subject to the Mozilla Public License
Version 1.1 (the "License"); you may not use this file except in
compliance with the License. You may obtain a copy of the License at
http://www.mozilla.org/MPL/

Software distributed under the License is distributed on an "AS IS"
basis, 0WITHOUT WARRANTY OF ANY KIND, either express or implied. See the
License for the specific language governing rights and limitations
under the License.

The Original Code is the OverbiteFF Gopher addon.

The Initial Developer of the Original Code is Cameron Kaiser.
Portions created by Cameron Kaiser are Copyright (C) 2008-2016
Cameron Kaiser. All Rights Reserved. Copyright (C) 2008-2016 Contributors
to the Overbite Project.

For users under the GNU Public License:

OverbiteFF Gopher/CSO Firefox addon
Copyright (C) 2008-2016 Cameron Kaiser
Copyright (C) 2008-2016 Contributors to the Overbite Project

This program is free software; you can redistribute it and/or
modify it under the terms of the GNU General Public License
as published by the Free Software Foundation; version 2.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program; if not, write to the Free Software
Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301, USA.
[ or http://www.gnu.org/licenses/gpl-2.0.html ]

For users under the GNU Lesser General Public License:

OverbiteFF Gopher/CSO Firefox addon
Copyright (C) 2008-2016 Cameron Kaiser
Copyright (C) 2008-2016 Contributors to the Overbite Project

This library is free software; you can redistribute it and/or
modify it under the terms of the GNU Lesser General Public
License as published by the Free Software Foundation; version 2.1.

This library is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
Lesser General Public License for more details.

You should have received a copy of the GNU Lesser General Public
License along with this library; if not, write to the Free Software
Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301, USA.
[ or http://www.gnu.org/licenses/lgpl-2.1.html ]

*/

#include "imgLoader.h"
#include "mozilla/ModuleUtils.h"
#include "mozilla/Preferences.h"
#include "nsBaseChannel.h"
#include "nsCExternalHandlerService.h"
#include "nsEscape.h"
#include "nsIAsyncInputStream.h"
#include "nsIAsyncOutputStream.h"
#include "nsICancelable.h"
#include "nsIDocument.h"
#include "nsIContentPolicy.h"
#include "nsIMIMEService.h"
#include "nsIPipe.h"
#include "nsIPropertyBag2.h"
#include "nsIProtocolProxyCallback.h"
#include "nsIProtocolProxyService.h"
#include "nsIProxiedProtocolHandler.h"
#include "nsIProxyInfo.h"
#include "nsIPrincipal.h"
#include "nsIPrompt.h"
#include "nsISocketTransport.h"
#include "nsISocketTransportService.h"
#include "nsIStandardURL.h"
#include "nsIStringBundle.h"
#include "nsIURL.h"
#include "nsNetCID.h"
#include "nsNetUtil.h"
#include "nsStreamUtils.h"
#include "nsStringStream.h"
#include "nsXULAppAPI.h"

namespace {

using mozilla::Preferences;

const int32_t kGopherPort = 70;
const uint32_t kMaxRequestLength = 8192;
const char kEnabledPref[] = "network.gopher.enabled";

bool
IsHexDigit(char aChar)
{
  return (aChar >= '0' && aChar <= '9') ||
         (aChar >= 'a' && aChar <= 'f') ||
         (aChar >= 'A' && aChar <= 'F');
}

bool
ValidEscapes(const nsACString& aInput)
{
  for (uint32_t i = 0; i < aInput.Length(); ++i) {
    if (aInput[i] == '%') {
      if (i + 2 >= aInput.Length() ||
          !IsHexDigit(aInput[i + 1]) || !IsHexDigit(aInput[i + 2])) {
        return false;
      }
      i += 2;
    }
  }
  return true;
}

bool
HasControl(const nsACString& aInput)
{
  for (uint32_t i = 0; i < aInput.Length(); ++i) {
    auto byte = static_cast<unsigned char>(aInput[i]);
    if (byte < 0x20 || byte == 0x7f) {
      return true;
    }
  }
  return false;
}

bool
IsGopherPort(int32_t aPort)
{
  // OverbiteFF's Gopher and hybrid server ports. The other legacy
  // services have separate, narrower rules below.
  switch (aPort) {
    case 70: case 71: case 72: case 80: case 1070: case 2347:
    case 3000: case 3070: case 3099: case 4323: case 7055: case 7070:
    case 7071: case 7072: case 7077: case 7080: case 7777: case 27070:
      return true;
    default:
      return false;
  }
}

bool
IsMenuPreview(nsILoadInfo* aLoadInfo, char aType)
{
  auto policyType = aLoadInfo->GetExternalContentPolicyType();
  if (!(policyType == nsIContentPolicy::TYPE_IMAGE &&
        (aType == 'g' || aType == 'p' || aType == 'I')) &&
      !(policyType == nsIContentPolicy::TYPE_SUBDOCUMENT &&
        (aType == '0' || aType == 'h'))) {
    return false;
  }

  nsINode* node = aLoadInfo->LoadingNode();
  if (!node) {
    return false;
  }
  nsCOMPtr<nsIPropertyBag2> source = do_QueryInterface(node->OwnerDoc()->GetChannel());
  bool isMenu = false;
  return source &&
         NS_SUCCEEDED(source->GetPropertyAsBool(NS_LITERAL_STRING("gopherMenu"),
                                                &isMenu)) && isMenu;
}

// Type I carries no format on the wire. Use the browser's MIME mappings
// and image support, and keep OverbiteFF's fallback for opaque selectors.
void
GenericImageType(const nsCString& aSelector, nsACString& aMimeType)
{
  int32_t dot = aSelector.RFindChar('.');
  if (dot < 0 || dot < aSelector.RFindChar('/')) {
    aMimeType.AssignLiteral("image/jpeg");
    return;
  }

  const auto extension = Substring(aSelector, dot + 1);
  if (extension.LowerCaseEqualsLiteral("icon")) {
    aMimeType.AssignLiteral("image/x-icon");
    return;
  }
  if (extension.LowerCaseEqualsLiteral("xbm")) {
    aMimeType.AssignLiteral("image/x-xbitmap");
    return;
  }
  if (extension.LowerCaseEqualsLiteral("tif") ||
      extension.LowerCaseEqualsLiteral("tiff")) {
    aMimeType.AssignLiteral("image/tiff");
    return;
  }

  nsCOMPtr<nsIMIMEService> mimeService = do_GetService(NS_MIMESERVICE_CONTRACTID);
  nsAutoCString imageType;
  if (mimeService &&
      NS_SUCCEEDED(mimeService->GetTypeFromExtension(extension, imageType))) {
    ToLowerCase(imageType);
    if (StringBeginsWith(imageType, NS_LITERAL_CSTRING("image/")) &&
        imgLoader::SupportImageWithMimeType(imageType.get(),
                                            AcceptedMimeTypes::IMAGES_AND_DOCUMENTS)) {
      aMimeType.Assign(imageType);
      return;
    }
  }

  aMimeType.AssignLiteral("image/jpeg");
}

// OverbiteFF's item-type dispatch, with unknown types sent to Downloads.
const char*
ContentType(char aType)
{
  switch (aType) {
    case '0':
    case '2': return "text/plain";
    case '1':
    case '7': return "text/html";
    case 'c': return "text/css";
    case 'd': return "application/pdf";
    case 'g': return "image/gif";
    case 'h': return "text/html";
    case 'p': return "image/png";
    case 'x': return "application/xml";
    default: return "application/octet-stream";
  }
}

class GopherChannel final : public nsBaseChannel
                          , public nsIProtocolProxyCallback
{
public:
  NS_DECL_ISUPPORTS_INHERITED
  NS_DECL_NSIPROTOCOLPROXYCALLBACK

  GopherChannel(nsIURI* aURI, nsIProxyInfo* aProxy, uint32_t aProxyFlags,
                nsIURI* aProxyURI)
    : mProxy(aProxy), mProxyURI(aProxyURI), mProxyFlags(aProxyFlags)
  {
    SetURI(aURI);
    DisallowThreadRetargeting();
    EnableSynthesizedProgressEvents(true);
  }

private:
  ~GopherChannel() = default;

  nsresult OpenContentStream(bool aAsync, nsIInputStream** aStream,
                             nsIChannel** aChannel) override;
  void OnChannelDone() override;
  nsresult Connect(nsIProxyInfo* aProxy);
  bool Confirm(const char* aTitleKey, const char* aMessageKey,
               const char16_t* aArgument = nullptr);

  nsCOMPtr<nsIProxyInfo> mProxy;
  nsCOMPtr<nsIURI> mProxyURI;
  nsCOMPtr<nsICancelable> mProxyRequest;
  nsCOMPtr<nsISocketTransport> mTransport;
  nsCOMPtr<nsIAsyncOutputStream> mResponse;
  nsCString mHost;
  nsCString mRequest;
  int32_t mPort = kGopherPort;
  uint32_t mProxyFlags;
};

NS_IMPL_ISUPPORTS_INHERITED(GopherChannel, nsBaseChannel, nsIProtocolProxyCallback)

nsresult
GopherChannel::OpenContentStream(bool aAsync, nsIInputStream** aStream,
                                 nsIChannel** aChannel)
{
  if (!Preferences::GetBool(kEnabledPref, true)) {
    return NS_ERROR_UNKNOWN_PROTOCOL;
  }
  if (!XRE_IsParentProcess()) {
    return NS_ERROR_NOT_AVAILABLE;
  }
  if (!aAsync) {
    return NS_ERROR_NOT_IMPLEMENTED;
  }

  nsCOMPtr<nsIURL> url = do_QueryInterface(URI());
  NS_ENSURE_TRUE(url, NS_ERROR_MALFORMED_URI);

  nsAutoCString path, query, userPass;
  url->GetAsciiHost(mHost);
  url->GetUserPass(userPass);
  url->GetFilePath(path);
  url->GetQuery(query);
  mPort = NS_GetRealPort(url);
  if (mHost.IsEmpty() || !userPass.IsEmpty() || path.IsEmpty() ||
      path[0] != '/' || !ValidEscapes(path) || !ValidEscapes(query)) {
    return NS_ERROR_MALFORMED_URI;
  }

  // Gopher selectors are byte strings. Decode once, after separating URL
  // syntax. Only a type 7 URL can carry a single encoded tab as a separator.
  nsCString item(Substring(path, 1));
  NS_UnescapeURL(item);
  char type = item.IsEmpty() ? '1' : item[0];
  nsCString selector(Substring(item, item.IsEmpty() ? 0 : 1));
  bool externalURL = type == 'h' &&
    (StringBeginsWith(selector, NS_LITERAL_CSTRING("URL:")) ||
     StringBeginsWith(selector, NS_LITERAL_CSTRING("/URL:")));
  bool capsAlias = StringEndsWith(mHost, NS_LITERAL_CSTRING(".caps"));
  bool capsRequest = capsAlias || (type == '1' && query.EqualsLiteral("caps=parent"));
  if (capsAlias) {
    mHost.Truncate(mHost.Length() - 5);
    NS_ENSURE_FALSE(mHost.IsEmpty(), NS_ERROR_MALFORMED_URI);
    nsresult rv = URI()->Clone(getter_AddRefs(mProxyURI));
    NS_ENSURE_SUCCESS(rv, rv);
    rv = mProxyURI->SetHost(mHost);
    NS_ENSURE_SUCCESS(rv, rv);
  }
  if (capsRequest) {
    query.Truncate();
  }

  int32_t separator = selector.FindChar('\t');
  bool hasSearch = separator >= 0 || !query.IsEmpty();
  if (type == '7' || type == '2') {
    if (separator >= 0) {
      if (type != '7' || !query.IsEmpty()) {
        return NS_ERROR_MALFORMED_URI;
      }
      query.Assign(Substring(selector, separator + 1));
      selector.Truncate(separator);
    } else {
      if (StringBeginsWith(query, NS_LITERAL_CSTRING("q="))) {
        query.Cut(0, 2);
        query.ReplaceChar('+', ' ');
      }
      NS_UnescapeURL(query);
    }
  } else if (!query.IsEmpty() && !externalURL) {
    NS_UnescapeURL(query);
    selector.Append('?');
    selector.Append(query);
    query.Truncate();
  }

  if (type < '!' || static_cast<unsigned char>(type) > '~' ||
      HasControl(selector) || HasControl(query) ||
      selector.Length() + query.Length() > kMaxRequestLength) {
    return NS_ERROR_MALFORMED_URI;
  }

  // The legacy text services accept only type 0. Daytime has no
  // request line. Keep all three services out of subresource loads.
  bool daytime = mPort == 13 && type == '0' && selector.IsEmpty();
  bool legacyText = daytime || ((mPort == 43 || mPort == 79) && type == '0');
  bool gopherPort = IsGopherPort(mPort);
  if (!gopherPort && !legacyText && !(mPort == 105 && type == '2')) {
    return NS_ERROR_PORT_ACCESS_NOT_ALLOWED;
  }
  if (capsRequest && !gopherPort) {
    return NS_ERROR_PORT_ACCESS_NOT_ALLOWED;
  }
  if (!capsRequest && (type == 'i' || type == '3' || type == '8' || type == 'T')) {
    return NS_ERROR_MALFORMED_URI;
  }

  bool topLevel = mLoadInfo && mLoadInfo->GetExternalContentPolicyType() ==
                              nsIContentPolicy::TYPE_DOCUMENT;
  if (mLoadInfo) {
    auto policyType = mLoadInfo->GetExternalContentPolicyType();
    if (!topLevel && policyType != nsIContentPolicy::TYPE_SAVEAS_DOWNLOAD) {
      if (legacyText || mPort == 105 || externalURL || capsRequest) {
        return NS_ERROR_DOM_BAD_URI;
      }
      nsIPrincipal* principal = mLoadInfo->LoadingPrincipal();
      NS_ENSURE_TRUE(principal, NS_ERROR_DOM_BAD_URI);
      if (!IsMenuPreview(mLoadInfo, type)) {
        nsresult rv = principal->CheckMayLoad(url, false, false);
        NS_ENSURE_SUCCESS(rv, rv);
      }
    }
  }

  if (externalURL && !capsRequest) {
    uint32_t prefixLength = selector[0] == '/' ? 5 : 4;
    nsAutoCString target(Substring(selector, prefixLength));
    if (!query.IsEmpty()) {
      target.Append('?');
      target.Append(query);
    }
    nsCOMPtr<nsIURI> targetURI;
    nsresult rv = NS_NewURI(getter_AddRefs(targetURI), target);
    NS_ENSURE_SUCCESS(rv, rv);
    nsAutoCString scheme, host, credentials;
    targetURI->GetScheme(scheme);
    targetURI->GetAsciiHost(host);
    targetURI->GetUserPass(credentials);
    if (!(scheme.EqualsLiteral("http") || scheme.EqualsLiteral("https") ||
          scheme.EqualsLiteral("ftp") || scheme.EqualsLiteral("gopher")) ||
        host.IsEmpty() || !credentials.IsEmpty()) {
      return NS_ERROR_MALFORMED_URI;
    }
    nsAutoCString spec;
    targetURI->GetAsciiSpec(spec);
    if (!topLevel || !Confirm("externalTitle", "externalMessage",
                              NS_ConvertUTF8toUTF16(spec).get())) {
      return NS_BINDING_ABORTED;
    }
    return NS_NewChannelInternal(aChannel, targetURI, mLoadInfo);
  }

  if (topLevel && gopherPort && !capsRequest && !hasSearch && type != '1' &&
      type != '2' && type != '7' && (selector.IsEmpty() || selector.Last() == '/')) {
    const char fixPref[] = "network.gopher.fixItemType";
    bool fix;
    if (NS_FAILED(Preferences::GetBool(fixPref, &fix))) {
      fix = Confirm("itemTypeTitle", "itemTypeMessage");
    }
    if (fix) {
      nsCOMPtr<nsIURI> menuURI;
      nsresult rv = URI()->Clone(getter_AddRefs(menuURI));
      NS_ENSURE_SUCCESS(rv, rv);
      nsCString itemPath(path);
      int32_t typeLength = itemPath[1] == '%' ? 3 : 1;
      itemPath.Replace(1, typeLength, '1');
      rv = menuURI->SetPath(itemPath);
      NS_ENSURE_SUCCESS(rv, rv);
      return NS_NewChannelInternal(aChannel, menuURI, mLoadInfo);
    }
  }

  nsAutoCString mimeType;
  if (capsRequest) {
    mimeType.AssignLiteral("text/html");
  } else if (type == 'I') {
    GenericImageType(selector, mimeType);
  } else {
    mimeType.Assign(ContentType(type));
  }
  SetContentType(mimeType);
  uint32_t loadFlags;
  GetLoadFlags(&loadFlags);
  SetLoadFlags(loadFlags & ~nsIChannel::LOAD_CALL_CONTENT_SNIFFERS);

  bool searchForm = !capsRequest &&
    ((type == '7' && !hasSearch) ||
     (type == '2' && !hasSearch && (selector.IsEmpty() || selector.EqualsLiteral("/"))));
  if (topLevel && gopherPort && !capsRequest && !searchForm && type != '1' && type != '7') {
    SetPropertyAsBool(NS_LITERAL_STRING("gopherFile"), true);
  }
  if (capsRequest) {
    nsresult rv = PushStreamConverter("application/x-gopher-caps", "text/html");
    NS_ENSURE_SUCCESS(rv, rv);
  } else if (searchForm || type == '1' || type == '7') {
    if (!searchForm) {
      SetPropertyAsBool(NS_LITERAL_STRING("gopherMenu"), true);
    }
    nsresult rv = PushStreamConverter(searchForm ? "application/x-gopher-search" :
                                                 "application/x-gopher-menu",
                                      "text/html");
    NS_ENSURE_SUCCESS(rv, rv);
  } else if (Preferences::GetBool("network.gopher.stripTextTerminator", true) &&
             (StringBeginsWith(mimeType, NS_LITERAL_CSTRING("text/")) ||
              mimeType.EqualsLiteral("application/xml") ||
              mimeType.EqualsLiteral("image/svg+xml"))) {
    nsresult rv = PushStreamConverter("application/x-gopher-text", mimeType.get());
    NS_ENSURE_SUCCESS(rv, rv);
  } else if (mimeType.EqualsLiteral("application/octet-stream")) {
    SetContentDisposition(nsIChannel::DISPOSITION_ATTACHMENT);
    int32_t slash = selector.RFindChar('/');
    if (slash + 1 < static_cast<int32_t>(selector.Length())) {
      SetContentDispositionFilename(NS_ConvertUTF8toUTF16(Substring(selector, slash + 1)));
    }
  }

  if (searchForm) {
    return NS_NewCStringInputStream(aStream, EmptyCString());
  }
  if (NS_IsOffline()) {
    return NS_ERROR_OFFLINE;
  }

  if (capsRequest) {
    mRequest.AssignLiteral("caps.txt\r\n");
  } else if (type == '2') {
    mRequest.Assign(hasSearch ? query : selector);
    if (hasSearch && !StringBeginsWith(mRequest, NS_LITERAL_CSTRING("query "),
                          nsCaseInsensitiveCStringComparator())) {
      mRequest.Insert("query ", 0);
      mRequest.AppendLiteral(" return all");
    }
    mRequest.AppendLiteral("\r\nquit\r\n");
  } else if (!daytime) {
    mRequest.Assign(selector);
    if (type == '7' && (separator >= 0 || !query.IsEmpty())) {
      mRequest.Append('\t');
      mRequest.Append(query);
    }
    mRequest.AppendLiteral("\r\n");
  }

  nsCOMPtr<nsIAsyncInputStream> response;
  nsresult rv = NS_NewPipe2(getter_AddRefs(response), getter_AddRefs(mResponse),
                            true, true);
  NS_ENSURE_SUCCESS(rv, rv);

  if (mProxy) {
    rv = Connect(mProxy);
  } else {
    nsCOMPtr<nsIProtocolProxyService> proxyService =
      do_GetService(NS_PROTOCOLPROXYSERVICE_CONTRACTID, &rv);
    NS_ENSURE_SUCCESS(rv, rv);
    nsCOMPtr<nsISupports> proxyTarget = mProxyURI ?
      static_cast<nsISupports*>(mProxyURI.get()) : static_cast<nsIChannel*>(this);
    rv = proxyService->AsyncResolve(proxyTarget, mProxyFlags, this,
                                   getter_AddRefs(mProxyRequest));
  }
  NS_ENSURE_SUCCESS(rv, rv);
  response.forget(aStream);
  return NS_OK;
}

bool
GopherChannel::Confirm(const char* aTitleKey, const char* aMessageKey,
                       const char16_t* aArgument)
{
  nsCOMPtr<nsIPrompt> prompt;
  GetCallback(prompt);
  nsCOMPtr<nsIStringBundleService> strings = do_GetService(NS_STRINGBUNDLE_CONTRACTID);
  if (!prompt || !strings) {
    return false;
  }
  nsCOMPtr<nsIStringBundle> bundle;
  nsresult rv = strings->CreateBundle("chrome://browser/locale/gopher.properties",
                                      getter_AddRefs(bundle));
  if (NS_FAILED(rv)) {
    return false;
  }

  nsXPIDLString title, message;
  rv = bundle->GetStringFromName(NS_ConvertASCIItoUTF16(aTitleKey).get(),
                                 getter_Copies(title));
  if (NS_FAILED(rv)) {
    return false;
  }
  const NS_ConvertASCIItoUTF16 key(aMessageKey);
  rv = aArgument ? bundle->FormatStringFromName(key.get(), &aArgument, 1,
                                                getter_Copies(message)) :
                   bundle->GetStringFromName(key.get(), getter_Copies(message));
  bool confirmed = false;
  return NS_SUCCEEDED(rv) &&
         NS_SUCCEEDED(prompt->Confirm(title.get(), message.get(), &confirmed)) &&
         confirmed;
}

NS_IMETHODIMP
GopherChannel::OnProxyAvailable(nsICancelable* aRequest, nsIChannel* aChannel,
                                nsIProxyInfo* aProxy, nsresult aStatus)
{
  mProxyRequest = nullptr;
  if (mResponse) {
    if (NS_SUCCEEDED(aStatus)) {
      aStatus = Preferences::GetBool(kEnabledPref, true) ?
                Connect(aProxy) : NS_ERROR_UNKNOWN_PROTOCOL;
    }
    if (NS_FAILED(aStatus)) {
      mResponse->CloseWithStatus(aStatus);
    }
  }
  return NS_OK;
}

nsresult
GopherChannel::Connect(nsIProxyInfo* aProxy)
{
  nsresult rv;
  nsCOMPtr<nsISocketTransportService> service =
    do_GetService(NS_SOCKETTRANSPORTSERVICE_CONTRACTID, &rv);
  NS_ENSURE_SUCCESS(rv, rv);
  nsCOMPtr<nsIEventTarget> target = ::do_QueryInterface(service, &rv);
  NS_ENSURE_SUCCESS(rv, rv);
  rv = service->CreateTransport(nullptr, 0, mHost, mPort, aProxy,
                                getter_AddRefs(mTransport));
  NS_ENSURE_SUCCESS(rv, rv);

  if (mLoadInfo) {
    auto attrs = mLoadInfo->GetOriginAttributes();
    mTransport->SetOriginAttributes(attrs);
  }
  bool isPrivate = false;
  GetIsChannelPrivate(&isPrivate);
  if (isPrivate) {
    mTransport->SetConnectionFlags(nsISocketTransport::NO_PERMANENT_STORAGE);
  }
  mTransport->SetTimeout(nsISocketTransport::TIMEOUT_CONNECT, 30);
  mTransport->SetTimeout(nsISocketTransport::TIMEOUT_READ_WRITE, 60);

  nsCOMPtr<nsIInputStream> input, request;
  nsCOMPtr<nsIOutputStream> output;
  rv = mTransport->OpenInputStream(nsITransport::OPEN_UNBUFFERED, 0, 0,
                                   getter_AddRefs(input));
  NS_ENSURE_SUCCESS(rv, rv);
  if (!mRequest.IsEmpty()) {
    rv = NS_NewCStringInputStream(getter_AddRefs(request), mRequest);
    NS_ENSURE_SUCCESS(rv, rv);
    rv = mTransport->OpenOutputStream(nsITransport::OPEN_UNBUFFERED, 0, 0,
                                      getter_AddRefs(output));
    NS_ENSURE_SUCCESS(rv, rv);
    rv = NS_AsyncCopy(request, output, target, NS_ASYNCCOPY_VIA_READSEGMENTS);
    NS_ENSURE_SUCCESS(rv, rv);
  }
  return NS_AsyncCopy(input, mResponse, target, NS_ASYNCCOPY_VIA_WRITESEGMENTS);
}

void
GopherChannel::OnChannelDone()
{
  // History traversal must consult the preference again when reloading Gopher.
  if (mLoadInfo) {
    auto policyType = mLoadInfo->GetExternalContentPolicyType();
    if (policyType == nsIContentPolicy::TYPE_DOCUMENT ||
        policyType == nsIContentPolicy::TYPE_SUBDOCUMENT) {
      nsCOMPtr<nsIDocument> document;
      GetCallback(document);
      if (document && document->GetDocumentURI() && !document->GetBFCacheEntry()) {
        bool sameURI = false;
        URI()->Equals(document->GetDocumentURI(), &sameURI);
        if (sameURI) {
          document->DisallowBFCaching();
        }
      }
    }
  }
  mResponse = nullptr;
  if (mProxyRequest) {
    mProxyRequest->Cancel(NS_BINDING_ABORTED);
    mProxyRequest = nullptr;
  }
  if (mTransport) {
    mTransport->Close(NS_BINDING_ABORTED);
    mTransport = nullptr;
  }
}

class GopherProtocol final : public nsIProxiedProtocolHandler
{
public:
  NS_DECL_ISUPPORTS
  NS_DECL_NSIPROTOCOLHANDLER
  NS_DECL_NSIPROXIEDPROTOCOLHANDLER

private:
  ~GopherProtocol() = default;
};

NS_IMPL_ISUPPORTS(GopherProtocol, nsIProtocolHandler, nsIProxiedProtocolHandler)

NS_IMETHODIMP
GopherProtocol::GetScheme(nsACString& aScheme)
{
  aScheme.AssignLiteral("gopher");
  return NS_OK;
}

NS_IMETHODIMP
GopherProtocol::GetDefaultPort(int32_t* aPort)
{
  *aPort = kGopherPort;
  return NS_OK;
}

NS_IMETHODIMP
GopherProtocol::GetProtocolFlags(uint32_t* aFlags)
{
  *aFlags = URI_STD | ALLOWS_PROXY | URI_LOADABLE_BY_ANYONE | URI_FORBIDS_COOKIE_ACCESS;
  return NS_OK;
}

NS_IMETHODIMP
GopherProtocol::AllowPort(int32_t aPort, const char* aScheme, bool* aAllowed)
{
  // Check the item type and load context in OpenContentStream.
  *aAllowed = aPort == 13 || aPort == 43 || aPort == 79;
  return NS_OK;
}

NS_IMETHODIMP
GopherProtocol::NewURI(const nsACString& aSpec, const char* aCharset,
                      nsIURI* aBase, nsIURI** aResult)
{
  // Places parses keyword bookmark templates before substituting %s or %S.
  // Validate percent escapes in OpenContentStream, when opening a request,
  // so these templates can still be read, edited and removed.
  if (HasControl(aSpec) || aSpec.FindChar('\\') >= 0) {
    return NS_ERROR_MALFORMED_URI;
  }
  if (StringBeginsWith(aSpec, NS_LITERAL_CSTRING("gopher:"),
                       nsCaseInsensitiveCStringComparator()) &&
      (aSpec.Length() <= 9 || aSpec[7] != '/' || aSpec[8] != '/' ||
       aSpec[9] == '/' || aSpec[9] == '?' || aSpec[9] == '#')) {
    return NS_ERROR_MALFORMED_URI;
  }

  nsresult rv;
  nsCOMPtr<nsIStandardURL> url = do_CreateInstance(NS_STANDARDURL_CONTRACTID, &rv);
  NS_ENSURE_SUCCESS(rv, rv);
  rv = url->Init(nsIStandardURL::URLTYPE_AUTHORITY, kGopherPort, aSpec, aCharset, aBase);
  NS_ENSURE_SUCCESS(rv, rv);
  return CallQueryInterface(url, aResult);
}

NS_IMETHODIMP
GopherProtocol::NewChannel(nsIURI* aURI, nsIChannel** aChannel)
{
  return NewChannel2(aURI, nullptr, aChannel);
}

NS_IMETHODIMP
GopherProtocol::NewChannel2(nsIURI* aURI, nsILoadInfo* aLoadInfo, nsIChannel** aChannel)
{
  return NewProxiedChannel2(aURI, nullptr, 0, nullptr, aLoadInfo, aChannel);
}

NS_IMETHODIMP
GopherProtocol::NewProxiedChannel(nsIURI* aURI, nsIProxyInfo* aProxy, uint32_t aProxyFlags,
                                 nsIURI* aProxyURI, nsIChannel** aChannel)
{
  return NewProxiedChannel2(aURI, aProxy, aProxyFlags, aProxyURI, nullptr, aChannel);
}

NS_IMETHODIMP
GopherProtocol::NewProxiedChannel2(nsIURI* aURI, nsIProxyInfo* aProxy, uint32_t aProxyFlags,
                                  nsIURI* aProxyURI, nsILoadInfo* aLoadInfo,
                                  nsIChannel** aChannel)
{
  RefPtr<GopherChannel> channel = new GopherChannel(aURI, aProxy, aProxyFlags, aProxyURI);
  channel->SetLoadInfo(aLoadInfo);
  channel.forget(aChannel);
  return NS_OK;
}

#define GOPHERPROTOCOL_CID \
  { 0xc0ad9766, 0x5eb9, 0x4bda, { 0xa2, 0x4f, 0xf9, 0x77, 0xf5, 0x43, 0xdc, 0x6b } }

NS_GENERIC_FACTORY_CONSTRUCTOR(GopherProtocol)
NS_DEFINE_NAMED_CID(GOPHERPROTOCOL_CID);

const mozilla::Module::CIDEntry kCIDs[] = {
  { &kGOPHERPROTOCOL_CID, false, nullptr, GopherProtocolConstructor },
  { nullptr }
};

const mozilla::Module::ContractIDEntry kContracts[] = {
  { NS_NETWORK_PROTOCOL_CONTRACTID_PREFIX "gopher", &kGOPHERPROTOCOL_CID },
  { nullptr }
};

const mozilla::Module kModule = {
  mozilla::Module::kVersion,
  kCIDs,
  kContracts
};

} // namespace

NSMODULE_DEFN(GopherProtocolModule) = &kModule;
